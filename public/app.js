const socket = io();

// DOM Elements
const joinScreen = document.getElementById('join-screen');
const mainScreen = document.getElementById('main-screen');
const nameInput = document.getElementById('name-input');
const participantCount = document.getElementById('participant-count');
const joinBtn = document.getElementById('join-btn');
const myRoleBadge = document.getElementById('my-role-badge');
const participantsList = document.getElementById('participants-list');
const localMeterBar = document.getElementById('local-meter-bar');
const openMicToggle = document.getElementById('open-mic-toggle');
const pttBtn = document.getElementById('ptt-btn');
const emergencyMuteBtn = document.getElementById('emergency-mute-btn');
const audioContainer = document.getElementById('audio-container');
const serverIpDisplay = document.getElementById('server-ip-display');
const networkSchemaSelect = document.getElementById('network-schema');

// Fetch Server IP
fetch('/api/server-info')
  .then(res => res.json())
  .then(data => {
    if (serverIpDisplay) {
      serverIpDisplay.innerHTML = `Akses LAN: <strong>https://${data.ip}:${data.port}</strong><br><small style="color: #ffaa00;">Abaikan peringatan keamanan / klik "Proceed to unsafe"</small>`;
    }
  })
  .catch(err => {
    if (serverIpDisplay) serverIpDisplay.innerText = "Gagal memuat IP Server";
  });

// State
let myRole = '';
let localStream = null;
let audioContext = null;
let analyser = null;
let microphone = null;
let javascriptNode = null;
const peers = {}; // { socketId: RTCPeerConnection }
const rtcConfig = {
  iceServers: []
};

// Request mic permission on page load
window.addEventListener('load', async () => {
  try {
    localStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true
      },
      video: false
    });
    setupAudioMeter(localStream);
    // Initially mute unless open mic is checked
    setMicState(openMicToggle.checked);
    console.log("Mic access granted on load.");
  } catch (err) {
    console.warn("Izin mic otomatis ditolak/gagal di awal. Akan dicoba lagi saat klik Join.", err);
  }
});

// Join Event
joinBtn.addEventListener('click', async () => {
  myRole = nameInput.value.trim() || 'Panitia';
  const networkSchema = networkSchemaSelect ? networkSchemaSelect.value : 'same-network';
  
  if (networkSchema === 'different-network') {
    rtcConfig.iceServers = [ { urls: 'stun:stun.l.google.com:19302' } ];
  } else {
    rtcConfig.iceServers = [];
  }
  
  try {
    // 1. Get Microphone Access (if not already granted on page load)
    if (!localStream) {
      localStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        },
        video: false
      });
      // 2. Setup Audio Meter
      setupAudioMeter(localStream);
      // Default to muted unless Open Mic is checked
      setMicState(openMicToggle.checked);
    }

    // 3. Update UI
    joinScreen.classList.remove('active');
    mainScreen.classList.add('active');
    myRoleBadge.textContent = myRole;
    
    addParticipantUI('me', myRole, true);

    if (myRole.toLowerCase().includes('koordinator')) {
      emergencyMuteBtn.classList.remove('hidden');
    }

    // 4. Connect to Server
    socket.emit('join', { name: myRole, role: myRole });

  } catch (err) {
    console.error("Error accessing microphone:", err);
    alert("Gagal mengakses mikrofon. Pastikan Anda memberikan izin dan menggunakan koneksi aman (HTTPS/localhost/Flag Chrome).");
  }
});

// Setup Audio Meter using Web Audio API
function setupAudioMeter(stream) {
  audioContext = new (window.AudioContext || window.webkitAudioContext)();
  analyser = audioContext.createAnalyser();
  microphone = audioContext.createMediaStreamSource(stream);
  javascriptNode = audioContext.createScriptProcessor(2048, 1, 1);

  analyser.smoothingTimeConstant = 0.8;
  analyser.fftSize = 1024;

  microphone.connect(analyser);
  analyser.connect(javascriptNode);
  javascriptNode.connect(audioContext.destination);

  javascriptNode.onaudioprocess = () => {
    // Only show meter if mic is actively transmitting
    if (!localStream.getAudioTracks()[0].enabled) {
      localMeterBar.style.width = '0%';
      return;
    }

    const array = new Uint8Array(analyser.frequencyBinCount);
    analyser.getByteFrequencyData(array);
    let values = 0;
    const length = array.length;
    for (let i = 0; i < length; i++) {
      values += (array[i]);
    }
    const average = values / length;
    
    // Calculate percentage (max average is usually around 100-120 depending on volume)
    let percent = Math.min(100, Math.max(0, (average / 100) * 100));
    localMeterBar.style.width = `${percent}%`;
  };
}

// Push to Talk Logic
function setMicState(enabled) {
  if (localStream) {
    localStream.getAudioTracks()[0].enabled = enabled;
  }
}

// Mouse / Touch Events for PTT
const handlePttDown = (e) => {
  e.preventDefault();
  if (!openMicToggle.checked) {
    setMicState(true);
    pttBtn.classList.add('active');
  }
};

const handlePttUp = (e) => {
  e.preventDefault();
  if (!openMicToggle.checked) {
    setMicState(false);
    pttBtn.classList.remove('active');
  }
};

pttBtn.addEventListener('mousedown', handlePttDown);
pttBtn.addEventListener('touchstart', handlePttDown);

pttBtn.addEventListener('mouseup', handlePttUp);
pttBtn.addEventListener('mouseleave', handlePttUp);
pttBtn.addEventListener('touchend', handlePttUp);

// Open Mic Toggle Logic
openMicToggle.addEventListener('change', (e) => {
  const isOpen = e.target.checked;
  setMicState(isOpen);
  if (isOpen) {
    pttBtn.classList.add('disabled');
    pttBtn.textContent = 'OPEN MIC AKTIF';
  } else {
    pttBtn.classList.remove('disabled');
    pttBtn.textContent = 'TEKAN UNTUK BICARA';
  }
});

// Emergency Mute (Coordinator)
emergencyMuteBtn.addEventListener('click', () => {
  if (confirm("Mute semua saluran masuk? Ini akan membisukan Cam1 dan Cam2 di perangkat Anda.")) {
    const audios = document.querySelectorAll('audio');
    audios.forEach(audio => {
      audio.muted = true;
    });
    alert("Semua audio masuk dibisukan sementara. Refresh halaman untuk mendengarkan kembali.");
  }
});

// --- WebRTC & Socket.IO Signaling ---

const iceCandidateQueue = {}; // socketId -> RTCIceCandidate[]

function addParticipantUI(id, name, isMe = false) {
  let li = document.getElementById(`status-${id}`);
  if (!li) {
    li = document.createElement('li');
    li.id = `status-${id}`;
    participantsList.appendChild(li);
  }
  li.textContent = `🟢 ${name} ${isMe ? '(Anda)' : ''}`;
  updateParticipantCount();
}

function removeParticipantUI(id) {
  const li = document.getElementById(`status-${id}`);
  if (li) {
    li.remove();
  }
  updateParticipantCount();
}

function updateParticipantCount() {
  if (participantCount) {
    participantCount.textContent = participantsList.children.length;
  }
}

function createPeerConnection(socketId, role) {
  const pc = new RTCPeerConnection(rtcConfig);
  peers[socketId] = pc;

  // Add local stream tracks to PC
  localStream.getTracks().forEach(track => {
    pc.addTrack(track, localStream);
  });

  // Handle remote stream
  pc.ontrack = (event) => {
    let audioEl = document.getElementById(`audio-${socketId}`);
    if (!audioEl) {
      audioEl = document.createElement('audio');
      audioEl.id = `audio-${socketId}`;
      audioEl.autoplay = true;
      audioEl.playsInline = true;
      audioContainer.appendChild(audioEl);
    }
    audioEl.srcObject = event.streams[0];
    
    audioEl.play().catch(err => console.warn("Autoplay diblokir:", err));
  };

  pc.oniceconnectionstatechange = () => {
    if (pc.iceConnectionState === 'failed') {
      alert("Koneksi gagal tersambung ke perangkat lain! Router Anda memblokir koneksi P2P. Coba gunakan fitur Open Mic jika suara masih belum muncul.");
    }
  };

  // Handle ICE Candidates
  pc.onicecandidate = (event) => {
    if (event.candidate) {
      socket.emit('ice-candidate', {
        target: socketId,
        candidate: event.candidate
      });
    }
  };

  return pc;
}

// When receiving current users after joining
socket.on('current-users', (users) => {
  users.forEach(user => {
    addParticipantUI(user.id, user.name || user.role);
    
    // Create PC and send offer
    const pc = createPeerConnection(user.id, user.name || user.role);
    pc.createOffer()
      .then(offer => pc.setLocalDescription(offer))
      .then(() => {
        socket.emit('offer', {
          target: user.id,
          sdp: pc.localDescription
        });
      });
  });
});

// When a new user joins
socket.on('user-joined', (user) => {
  addParticipantUI(user.id, user.name || user.role);
  // We wait for their offer
});

// When someone disconnects
socket.on('user-disconnected', (socketId) => {
  if (peers[socketId]) {
    peers[socketId].close();
    delete peers[socketId];
    
    const audioEl = document.getElementById(`audio-${socketId}`);
    if (audioEl) audioEl.remove();
  }

  removeParticipantUI(socketId);
  delete iceCandidateQueue[socketId];
});

// Handle Incoming Offer
socket.on('offer', async (data) => {
  addParticipantUI(data.caller, data.callerData.name || data.callerData.role);

  const pc = createPeerConnection(data.caller, data.callerData.name || data.callerData.role);
  await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
  
  // Process queued ICE candidates
  if (iceCandidateQueue[data.caller]) {
    for (const candidate of iceCandidateQueue[data.caller]) {
      try { await pc.addIceCandidate(candidate); } catch(e) { console.error(e); }
    }
    delete iceCandidateQueue[data.caller];
  }

  const answer = await pc.createAnswer();
  await pc.setLocalDescription(answer);

  socket.emit('answer', {
    target: data.caller,
    sdp: pc.localDescription
  });
});

// Handle Incoming Answer
socket.on('answer', async (data) => {
  const pc = peers[data.callee];
  if (pc) {
    if (pc.signalingState !== 'have-local-offer') {
      console.warn('Ignoring answer in state: ' + pc.signalingState);
      return;
    }
    
    try {
      await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
      
      // Process queued ICE candidates
      if (iceCandidateQueue[data.callee]) {
        for (const candidate of iceCandidateQueue[data.callee]) {
          try { await pc.addIceCandidate(candidate); } catch(e) { console.error(e); }
        }
        delete iceCandidateQueue[data.callee];
      }
    } catch (e) {
      console.error('Failed to set remote answer:', e);
    }
  }
});

// Handle Incoming ICE Candidate
socket.on('ice-candidate', async (data) => {
  const candidate = new RTCIceCandidate(data.candidate);
  const pc = peers[data.sender];
  if (pc && pc.remoteDescription && pc.remoteDescription.type) {
    try {
      await pc.addIceCandidate(candidate);
    } catch (e) {
      console.error('Error adding ICE candidate', e);
    }
  } else {
    // Queue it until remote description is set
    if (!iceCandidateQueue[data.sender]) iceCandidateQueue[data.sender] = [];
    iceCandidateQueue[data.sender].push(candidate);
  }
});

// Handle Server Emergency Mute
socket.on('emergency-mute', () => {
  console.log("Emergency mute received.");
  // Optional: visually show it was muted or actually mute things.
});

// --- PWA Installation ---
let deferredPrompt;
const installAppBtn = document.getElementById('install-app-btn');

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredPrompt = e;
  installAppBtn.classList.remove('hidden');
});

installAppBtn.addEventListener('click', async () => {
  if (deferredPrompt) {
    deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === 'accepted') {
      installAppBtn.classList.add('hidden');
    }
    deferredPrompt = null;
  }
});
window.addEventListener('appinstalled', () => {
  installAppBtn.classList.add('hidden');
  console.log('PWA was installed');
});
