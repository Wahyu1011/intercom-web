const express = require('express');
const https = require('https');
const { Server } = require('socket.io');
const path = require('path');
const os = require('os');
const selfsigned = require('selfsigned');

const app = express();

// Generate self-signed certificate on the fly
(async () => {
  try {
    const attrs = [{ name: 'commonName', value: 'localhost' }];
    const pems = await selfsigned.generate(attrs, { days: 365 });

const httpsServer = https.createServer({ key: pems.private, cert: pems.cert }, app);
const httpServer = require('http').createServer(app);

const io = new Server({
  cors: {
    origin: "*"
  }
});
io.attach(httpsServer);
io.attach(httpServer);

// Serve static files from public directory
app.use(express.static(path.join(__dirname, 'public')));

const PORT = process.env.PORT || 3010;
const PORT_HTTPS = 3011;

app.get('/api/server-info', (req, res) => {
  let serverIp = 'localhost';
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        serverIp = iface.address;
        // Keep looking or just take the first one? The first non-internal is usually fine.
      }
    }
  }
  res.json({ ip: serverIp, port: PORT_HTTPS });
});

// Store connected users { socketId: { name, role } }
const users = {};

io.on('connection', (socket) => {
  console.log(`User connected: ${socket.id}`);

  // Handle user joining
  socket.on('join', (userData) => {
    users[socket.id] = {
      id: socket.id,
      name: userData.name,
      role: userData.role // 'Koordinator', 'Cam1', 'Cam2'
    };
    
    // Broadcast to others that a new user joined
    socket.broadcast.emit('user-joined', users[socket.id]);
    
    // Send current users to the newly joined user
    socket.emit('current-users', Object.values(users).filter(u => u.id !== socket.id));
    
    console.log(`${userData.name} joined the intercom.`);
  });

  // WebRTC Signaling: Offer
  socket.on('offer', (data) => {
    socket.to(data.target).emit('offer', {
      caller: socket.id,
      sdp: data.sdp,
      callerData: users[socket.id]
    });
  });

  // WebRTC Signaling: Answer
  socket.on('answer', (data) => {
    socket.to(data.target).emit('answer', {
      callee: socket.id,
      sdp: data.sdp
    });
  });

  // WebRTC Signaling: ICE Candidate
  socket.on('ice-candidate', (data) => {
    socket.to(data.target).emit('ice-candidate', {
      sender: socket.id,
      candidate: data.candidate
    });
  });

  // Emergency Mute Command (Coordinator only)
  socket.on('emergency-mute', () => {
    if (users[socket.id] && users[socket.id].role === 'Koordinator') {
      console.log('Emergency mute triggered by Coordinator');
      socket.broadcast.emit('emergency-mute');
    }
  });

  // Handle Disconnect
  socket.on('disconnect', () => {
    console.log(`User disconnected: ${socket.id}`);
    if (users[socket.id]) {
      const name = users[socket.id].name;
      delete users[socket.id];
      socket.broadcast.emit('user-disconnected', socket.id);
      console.log(`${name} left the intercom.`);
    }
  });
});

const HOST = '0.0.0.0';

httpServer.listen(PORT, HOST, () => {
  console.log(`HTTP Server is running on http://${HOST}:${PORT} (For local development)`);
});

httpsServer.listen(PORT_HTTPS, HOST, () => {
  console.log(`HTTPS Server is running securely on https://${HOST}:${PORT_HTTPS}`);
  console.log(`Access this via https://<YOUR-LAN-IP>:${PORT_HTTPS} from other devices (required for Mic access).`);
});
  } catch (err) {
    console.error("Failed to start server:", err);
  }
})();
