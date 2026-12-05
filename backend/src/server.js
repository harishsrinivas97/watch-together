const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });
const express = require('express');
const http = require('http');
const cors = require('cors');
const { Server } = require('socket.io');

const { initDB, isMemoryMode } = require('./config/db');
const authRoutes = require('./routes/auth');
const { roomRouter } = require('./routes/rooms');
const { transcodeRouter, purgeTranscodeTempDir, shutdownAllTranscodes } = require('./routes/transcode');
const { setupSocketIO } = require('./socket/signaling');

const app = express();
const server = http.createServer(app);

app.use(
  cors({
    origin: true,
    credentials: true
  })
);

app.use(express.json({ limit: '2mb' }));
app.use(
  '/uploads',
  (_req, res, next) => {
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    next();
  },
  express.static(path.join(__dirname, '../uploads'))
);

app.get('/api/health', (_req, res) => {
  res.json({
    status: 'ok',
    service: 'Watch Together Signaling & API Server',
    database: isMemoryMode() ? 'in-memory-fallback' : 'mysql',
    storageMode: 'zero-disk-source-bridge'
  });
});

app.use('/api/auth', authRoutes);
app.use('/api/rooms', roomRouter);
app.use('/api/rooms', transcodeRouter);

// Serve built frontend in production if present
const frontendDist = path.join(__dirname, '../../frontend/dist');
app.use(express.static(frontendDist));
app.use((req, res, next) => {
  if (
    req.method !== 'GET' ||
    req.path.startsWith('/api') ||
    req.path.startsWith('/socket.io') ||
    req.path.startsWith('/uploads')
  ) {
    return next();
  }
  res.sendFile(path.join(frontendDist, 'index.html'), (err) => {
    if (err) res.status(404).json({ error: 'Not found' });
  });
});

// Clean JSON error handler (catches Multer file size/type errors & unexpected runtime errors)
app.use((err, _req, res, _next) => {
  if (err?.name === 'MulterError') {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: 'Uploaded image exceeds the 5 MB size limit' });
    }
    return res.status(400).json({ error: err.message });
  }
  if (err) {
    return res.status(err.status || 400).json({ error: err.message || 'Request failed' });
  }
  return res.status(500).json({ error: 'Internal server error' });
});

const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST']
  },
  maxHttpBufferSize: 5e6,
  pingTimeout: 60000,
  pingInterval: 25000
});

setupSocketIO(io);

const PORT = Number(process.env.PORT || 5000);

function startServer() {
  purgeTranscodeTempDir();
  return initDB().then(() => {
    return new Promise((resolve) => {
      server.listen(PORT, '0.0.0.0', () => {
        console.log(`🎬 Watch Together Server running on http://0.0.0.0:${PORT}`);
        resolve(server);
      });
    });
  });
}

function handleShutdown() {
  shutdownAllTranscodes();
  server.close(() => process.exit(0));
}

process.on('SIGINT', handleShutdown);
process.on('SIGTERM', handleShutdown);

if (require.main === module) {
  startServer();
}

module.exports = { app, server, io, startServer };
