const crypto = require('crypto');

const DEFAULT_CHUNK_SIZE = 512 * 1024; // 512 KB chunks (proxy-safe & low latency)
const MAX_CACHE_CHUNKS = 24; // 12 MB RAM LRU cache per active bridge, 0 bytes on disk
const CHUNK_TIMEOUT_MS = 25000;

// Active per-room byte-range bridges: roomId -> bridge state
const roomBridges = new Map();

let ioInstance = null;

function setBridgeIO(io) {
  ioInstance = io;
}

function createBridge({ roomId, hostUserId, hostSocketId, fileName, fileSize, mimeType }) {
  const key = String(roomId).toUpperCase();
  closeBridge(key);

  const bridge = {
    bridgeId: crypto.randomBytes(8).toString('hex'),
    secret: crypto.randomBytes(24).toString('hex'),
    roomId: key,
    hostUserId,
    hostSocketId,
    fileName: String(fileName || 'movie.mkv'),
    fileSize: Number(fileSize || 0),
    mimeType: String(mimeType || 'application/octet-stream'),
    chunkSize: DEFAULT_CHUNK_SIZE,
    cache: new Map(), // chunkIndex -> Buffer
    inFlight: new Map(), // chunkIndex -> Promise<Buffer>
    pendingRequests: new Map(), // reqId -> { resolve, reject, timer, chunkIndex }
    closed: false,
    createdAt: Date.now()
  };

  roomBridges.set(key, bridge);
  return bridge;
}

function getBridge(roomId) {
  return roomBridges.get(String(roomId || '').toUpperCase()) || null;
}

function updateBridgeSocket(roomId, hostUserId, socketId) {
  const bridge = getBridge(roomId);
  if (bridge && !bridge.closed && bridge.hostUserId === hostUserId) {
    bridge.hostSocketId = socketId;
  }
}

function closeBridge(roomId) {
  const key = String(roomId || '').toUpperCase();
  const bridge = roomBridges.get(key);
  if (!bridge) return;

  bridge.closed = true;
  for (const [, pending] of bridge.pendingRequests) {
    clearTimeout(pending.timer);
    pending.reject(new Error('Source bridge closed'));
  }
  bridge.pendingRequests.clear();
  bridge.inFlight.clear();
  bridge.cache.clear();
  roomBridges.delete(key);
}

function putCacheChunk(bridge, chunkIndex, buffer) {
  if (bridge.cache.has(chunkIndex)) {
    bridge.cache.delete(chunkIndex);
  }
  bridge.cache.set(chunkIndex, buffer);
  while (bridge.cache.size > MAX_CACHE_CHUNKS) {
    const oldestKey = bridge.cache.keys().next().value;
    bridge.cache.delete(oldestKey);
  }
}

function getCacheChunk(bridge, chunkIndex) {
  if (!bridge.cache.has(chunkIndex)) return null;
  const buf = bridge.cache.get(chunkIndex);
  // Refresh LRU order
  bridge.cache.delete(chunkIndex);
  bridge.cache.set(chunkIndex, buf);
  return buf;
}

function requestChunk(bridge, chunkIndex) {
  if (bridge.closed) {
    return Promise.reject(new Error('Bridge is closed'));
  }

  const cached = getCacheChunk(bridge, chunkIndex);
  if (cached) {
    return Promise.resolve(cached);
  }

  if (bridge.inFlight.has(chunkIndex)) {
    return bridge.inFlight.get(chunkIndex);
  }

  const start = chunkIndex * bridge.chunkSize;
  if (start >= bridge.fileSize) {
    return Promise.resolve(Buffer.alloc(0));
  }
  const end = Math.min(bridge.fileSize, start + bridge.chunkSize);

  if (!ioInstance || !bridge.hostSocketId) {
    return Promise.reject(new Error('Host socket unavailable for media bridge'));
  }

  const promise = new Promise((resolve, reject) => {
    const reqId = crypto.randomBytes(8).toString('hex');
    const timer = setTimeout(() => {
      bridge.pendingRequests.delete(reqId);
      bridge.inFlight.delete(chunkIndex);
      reject(new Error(`Timed out waiting for chunk ${chunkIndex} from host`));
    }, CHUNK_TIMEOUT_MS);

    bridge.pendingRequests.set(reqId, { resolve, reject, timer, chunkIndex });

    ioInstance.to(bridge.hostSocketId).emit('bridge-pull', {
      bridgeId: bridge.bridgeId,
      reqId,
      start,
      end
    });
  });

  bridge.inFlight.set(chunkIndex, promise);
  return promise;
}

function resolveBridgeChunk(roomId, bridgeId, reqId, buffer) {
  const bridge = getBridge(roomId);
  if (!bridge || bridge.closed || bridge.bridgeId !== bridgeId) {
    return false;
  }

  const pending = bridge.pendingRequests.get(reqId);
  if (!pending) {
    return false;
  }

  clearTimeout(pending.timer);
  bridge.pendingRequests.delete(reqId);
  bridge.inFlight.delete(pending.chunkIndex);

  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  putCacheChunk(bridge, pending.chunkIndex, buf);
  pending.resolve(buf);
  return true;
}

function failBridgeChunk(roomId, bridgeId, reqId, reason) {
  const bridge = getBridge(roomId);
  if (!bridge || bridge.bridgeId !== bridgeId) return false;
  const pending = bridge.pendingRequests.get(reqId);
  if (!pending) return false;

  clearTimeout(pending.timer);
  bridge.pendingRequests.delete(reqId);
  bridge.inFlight.delete(pending.chunkIndex);
  pending.reject(new Error(reason || 'Host failed to read file chunk'));
  return true;
}

function parseRangeHeader(rangeHeader, fileSize) {
  if (!rangeHeader || !rangeHeader.startsWith('bytes=')) {
    return { isRange: false, start: 0, end: Math.max(0, fileSize - 1) };
  }

  const spec = rangeHeader.replace('bytes=', '').split(',')[0].trim();
  const [rawStart, rawEnd] = spec.split('-');

  let start;
  let end;

  if (rawStart === '') {
    const suffixLen = Number(rawEnd);
    start = Math.max(0, fileSize - suffixLen);
    end = Math.max(0, fileSize - 1);
  } else {
    start = Number(rawStart);
    end = rawEnd ? Math.min(fileSize - 1, Number(rawEnd)) : Math.max(0, fileSize - 1);
  }

  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= fileSize) {
    return { invalid: true };
  }

  return { isRange: true, start, end };
}

async function serveBridgeStream(req, res) {
  const { roomId, bridgeId } = req.params;
  const bridge = getBridge(roomId);

  if (!bridge || bridge.closed || bridge.bridgeId !== bridgeId) {
    return res.status(404).end();
  }

  if (req.query.secret !== bridge.secret) {
    return res.status(403).end();
  }

  const fileSize = bridge.fileSize;
  if (fileSize <= 0) {
    return res.status(416).end();
  }

  const parsed = parseRangeHeader(req.headers.range, fileSize);
  if (parsed.invalid) {
    res.setHeader('Content-Range', `bytes */${fileSize}`);
    return res.status(416).end();
  }

  const { isRange, start, end } = parsed;
  const contentLength = end - start + 1;

  res.status(isRange ? 206 : 200);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Length', String(contentLength));
  if (isRange) {
    res.setHeader('Content-Range', `bytes ${start}-${end}/${fileSize}`);
  }

  if (req.method === 'HEAD') {
    return res.end();
  }

  let clientClosed = false;
  req.on('close', () => {
    clientClosed = true;
  });

  try {
    let cursor = start;
    let bytesServed = 0;

    while (cursor <= end && !clientClosed && !bridge.closed && !res.destroyed) {
      const chunkIndex = Math.floor(cursor / bridge.chunkSize);
      const offsetInChunk = cursor % bridge.chunkSize;

      // Once FFmpeg moves past initial peek, prefetch 1-2 chunks ahead in RAM
      if (bytesServed >= bridge.chunkSize) {
        const nextIdx = chunkIndex + 1;
        if (nextIdx * bridge.chunkSize < fileSize) {
          requestChunk(bridge, nextIdx).catch(() => {});
        }
        if (bytesServed >= bridge.chunkSize * 2 && (chunkIndex + 2) * bridge.chunkSize < fileSize) {
          requestChunk(bridge, chunkIndex + 2).catch(() => {});
        }
      }

      const chunkBuf = await requestChunk(bridge, chunkIndex);
      if (clientClosed || bridge.closed || res.destroyed) break;
      if (!chunkBuf || chunkBuf.length === 0) break;

      const remaining = end - cursor + 1;
      const available = chunkBuf.length - offsetInChunk;
      if (available <= 0) break;

      const sliceLen = Math.min(remaining, available);
      const slice = chunkBuf.subarray(offsetInChunk, offsetInChunk + sliceLen);

      const canContinue = res.write(slice);
      cursor += sliceLen;
      bytesServed += sliceLen;

      if (!canContinue && cursor <= end && !clientClosed && !res.destroyed) {
        await new Promise((resolve) => {
          const onDrain = () => {
            cleanup();
            resolve();
          };
          const onClose = () => {
            cleanup();
            resolve();
          };
          const cleanup = () => {
            res.off('drain', onDrain);
            req.off('close', onClose);
          };
          res.once('drain', onDrain);
          req.once('close', onClose);
        });
      }
    }

    if (!res.writableEnded) {
      res.end();
    }
  } catch (err) {
    if (!clientClosed && !res.headersSent) {
      res.status(502).end();
    } else if (!res.writableEnded) {
      res.destroy(err);
    }
  }
}

module.exports = {
  setBridgeIO,
  createBridge,
  getBridge,
  updateBridgeSocket,
  closeBridge,
  resolveBridgeChunk,
  failBridgeChunk,
  serveBridgeStream
};
