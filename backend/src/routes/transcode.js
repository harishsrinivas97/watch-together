const express = require('express');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const { authMiddleware, verifyToken } = require('../middleware/auth');
const { getPool, isMemoryMode, memoryStore } = require('../config/db');
const {
  createBridge,
  getBridge,
  closeBridge,
  resolveBridgeChunk,
  failBridgeChunk,
  serveBridgeStream
} = require('../utils/sourceBridge');

let ffmpegPath = 'ffmpeg';
try {
  const installerPath = require('@ffmpeg-installer/ffmpeg').path;
  if (installerPath && fs.existsSync(installerPath)) {
    ffmpegPath = installerPath;
  }
} catch {
  ffmpegPath = 'ffmpeg';
}

const router = express.Router();

const transcodeDir = path.join(__dirname, '../../uploads/transcode');

// Track active media metadata and shared fMP4 broadcast sessions per room (0 bytes movie storage on disk)
const roomMediaInfo = new Map(); // roomId -> { bridgeId, sourceUrl, duration, videoCodec, pixFmt, width, height, videoStreamIndex, audioTracks, subtitleTracks, cachedSubtitles }
const roomStreams = new Map(); // roomId -> { streamKey, ff, initChunks, initChunksBytes, subscribers, ended, errorMsg, cleanupTimer }

const LANG_MAP = {
  tam: 'Tamil',
  ta: 'Tamil',
  tamil: 'Tamil',
  tel: 'Telugu',
  te: 'Telugu',
  telugu: 'Telugu',
  hin: 'Hindi',
  hi: 'Hindi',
  hindi: 'Hindi',
  eng: 'English',
  en: 'English',
  english: 'English',
  mal: 'Malayalam',
  ml: 'Malayalam',
  kan: 'Kannada',
  kn: 'Kannada',
  jpn: 'Japanese',
  ja: 'Japanese',
  kor: 'Korean',
  ko: 'Korean',
  spa: 'Spanish',
  es: 'Spanish',
  fre: 'French',
  fra: 'French',
  fr: 'French',
  ger: 'German',
  deu: 'German',
  de: 'German',
  chi: 'Chinese',
  zho: 'Chinese',
  zh: 'Chinese',
  und: 'Unknown'
};

const BROWSER_AUDIO_CODECS = new Set(['aac', 'mp3', 'opus', 'vorbis', 'flac', 'pcm_s16le', 'pcm_f32le', 'pcm_u8']);
const BROWSER_VIDEO_CODECS = new Set(['h264', 'vp8', 'vp9', 'av1']);
const TEXT_SUBTITLE_CODECS = new Set(['subrip', 'srt', 'ass', 'ssa', 'webvtt', 'mov_text']);

function normalizeLanguage(code) {
  if (!code) return 'Unknown';
  const clean = code.trim().toLowerCase();
  return LANG_MAP[clean] || clean.charAt(0).toUpperCase() + clean.slice(1);
}

function parseDurationSeconds(stderr) {
  const match = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/i);
  if (!match) return 0;
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
}

function purgeTranscodeTempDir() {
  try {
    if (!fs.existsSync(transcodeDir)) return;
    const entries = fs.readdirSync(transcodeDir);
    for (const entry of entries) {
      const fullPath = path.join(transcodeDir, entry);
      try {
        fs.rmSync(fullPath, { recursive: true, force: true });
      } catch {
        // Ignore locked temp files
      }
    }
    if (entries.length > 0) {
      console.log(`🧹 Cleaned ${entries.length} stale temporary file(s) from uploads/transcode`);
    }
  } catch {
    // Ignore directory read errors
  }
}

async function getRoomRecord(roomId) {
  const key = String(roomId || '').toUpperCase();
  if (isMemoryMode()) {
    return memoryStore.rooms.get(key) || null;
  }
  const pool = getPool();
  const [rows] = await pool.query('SELECT * FROM rooms WHERE id = ?', [key]);
  return rows[0] || null;
}

async function verifyRoomParticipant(roomId, userId, { hostOnly = false } = {}) {
  const room = await getRoomRecord(roomId);
  if (!room || room.status === 'closed') return { ok: false, status: 404, error: 'Room not found or closed' };
  const isHost = room.host_id === userId;
  const isGuest = room.guest_id === userId;
  if (hostOnly && !isHost) return { ok: false, status: 403, error: 'Only the host can perform this action' };
  if (!isHost && !isGuest) return { ok: false, status: 403, error: 'Not a participant of this room' };
  return { ok: true, room, isHost };
}

/**
 * Probes any video input (local path or internal HTTP byte-range bridge) via ffmpeg -i.
 * Over the source bridge, FFmpeg reads only the container headers (~1-2 MB) in ~1 second.
 */
function probeMediaInfo(sourceInput) {
  return new Promise((resolve) => {
    const isHttp = /^https?:\/\//i.test(sourceInput);
    const args = [
      ...(isHttp ? ['-rw_timeout', '20000000', '-seekable', '1'] : []),
      '-i',
      sourceInput
    ];

    const ff = spawn(ffmpegPath, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';

    const killTimer = setTimeout(() => {
      if (!ff.killed) ff.kill('SIGKILL');
    }, 25000);

    ff.stderr.on('data', (chunk) => {
      if (stderr.length < 256 * 1024) {
        stderr += chunk.toString();
      }
    });

    ff.on('close', () => {
      clearTimeout(killTimer);
      const duration = parseDurationSeconds(stderr);
      const lines = stderr.split(/\r?\n/);

      let videoCodec = 'unknown';
      let pixFmt = 'yuv420p';
      let width = 0;
      let height = 0;
      let videoStreamIndex = 0;
      let foundMainVideo = false;

      const audioTracks = [];
      const subtitleTracks = [];
      let audioIdx = 0;
      let subIdx = 0;

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];

        // Match video streams, skipping attached cover art (mjpeg/png/bmp) when main video exists
        const videoMatch = line.match(
          /^\s*Stream #\d+:(\d+)(?:\([^)]*\))?:\s*Video:\s*([a-zA-Z0-9_]+)(.*)$/i
        );
        if (videoMatch) {
          const sIdx = Number(videoMatch[1]);
          const codec = videoMatch[2].toLowerCase();
          const rest = videoMatch[3] || '';
          const isAttachedPic = /\(attached pic\)/i.test(line) || ['mjpeg', 'png', 'bmp', 'gif'].includes(codec);

          if (!foundMainVideo && !isAttachedPic) {
            foundMainVideo = true;
            videoStreamIndex = sIdx;
            videoCodec = codec;
            const resMatch = rest.match(/,\s*(\d{2,5})x(\d{2,5})(?:[\s,]|$)/);
            if (resMatch) {
              width = Number(resMatch[1]);
              height = Number(resMatch[2]);
            }
            const pixMatch = rest.match(/,\s*(yuv[a-z0-9]+|nv12|rgb[a-z0-9]+|gbrp[a-z0-9]*)/i);
            if (pixMatch) {
              pixFmt = pixMatch[1].toLowerCase();
            }
          }
          continue;
        }

        // Match audio streams
        const audioMatch = line.match(
          /^\s*Stream #\d+:(\d+)(?:\(([^)]*)\))?:\s*Audio:\s*([^,\r\n]+)(?:,\s*([^,\r\n]+))?(?:,\s*([^,\r\n]+))?/i
        );
        if (audioMatch) {
          let langCode = (audioMatch[2] || '').trim();
          const codec = (audioMatch[3] || '').trim().split(' ')[0].toLowerCase();
          const channels = (audioMatch[5] || '').trim();
          const isDefault = /\(default\)/i.test(line);
          let title = '';

          for (let j = i + 1; j < Math.min(i + 7, lines.length); j++) {
            if (/^\s*(Stream #|Chapter #)/i.test(lines[j])) break;
            const titleMatch = lines[j].match(/^\s*title\s*:\s*(.+)$/i);
            if (titleMatch && !title) title = titleMatch[1].trim();
            const langMetaMatch = lines[j].match(/^\s*language\s*:\s*(.+)$/i);
            if (langMetaMatch && !langCode) langCode = langMetaMatch[1].trim();
          }

          const language = normalizeLanguage(langCode);
          audioTracks.push({
            index: audioIdx,
            streamIndex: Number(audioMatch[1]),
            langCode: langCode || 'und',
            language,
            title,
            codec,
            channels,
            isDefault
          });
          audioIdx++;
          continue;
        }

        // Match subtitle streams
        const subMatch = line.match(
          /^\s*Stream #\d+:(\d+)(?:\(([^)]*)\))?:\s*Subtitle:\s*([a-zA-Z0-9_]+)/i
        );
        if (subMatch) {
          let langCode = (subMatch[2] || '').trim();
          const codec = subMatch[3].toLowerCase();
          let title = '';

          for (let j = i + 1; j < Math.min(i + 7, lines.length); j++) {
            if (/^\s*(Stream #|Chapter #)/i.test(lines[j])) break;
            const titleMatch = lines[j].match(/^\s*title\s*:\s*(.+)$/i);
            if (titleMatch && !title) title = titleMatch[1].trim();
            const langMetaMatch = lines[j].match(/^\s*language\s*:\s*(.+)$/i);
            if (langMetaMatch && !langCode) langCode = langMetaMatch[1].trim();
          }

          const language = normalizeLanguage(langCode);
          subtitleTracks.push({
            index: subIdx,
            streamIndex: Number(subMatch[1]),
            langCode: langCode || 'und',
            language: language !== 'Unknown' ? language : title || `Subtitle ${subIdx + 1}`,
            title,
            codec,
            supported: TEXT_SUBTITLE_CODECS.has(codec)
          });
          subIdx++;
        }
      }

      // Disambiguate audio labels when multiple tracks share the same title or lack language metadata
      const titleCounts = new Map();
      for (const t of audioTracks) {
        if (t.title) titleCounts.set(t.title, (titleCounts.get(t.title) || 0) + 1);
      }

      for (const t of audioTracks) {
        const cleanCh = t.channels ? ` • ${t.channels}` : '';
        if (t.language !== 'Unknown') {
          t.displayLabel = t.language;
        } else if (t.title && (titleCounts.get(t.title) || 0) === 1) {
          t.displayLabel = t.title;
        } else {
          t.displayLabel = `Track ${t.index + 1}${cleanCh ? ` (${t.channels})` : ''}`;
        }
        // Keep `language` field populated for UI backward compatibility
        t.language = t.displayLabel;
      }

      resolve({
        duration,
        videoCodec,
        pixFmt,
        width,
        height,
        videoStreamIndex,
        audioTracks,
        subtitleTracks: subtitleTracks.filter((s) => s.supported)
      });
    });

    ff.on('error', () => {
      clearTimeout(killTimer);
      resolve({
        duration: 0,
        videoCodec: 'unknown',
        pixFmt: 'yuv420p',
        width: 0,
        height: 0,
        videoStreamIndex: 0,
        audioTracks: [],
        subtitleTracks: []
      });
    });
  });
}

function isEightBitPixFmt(pixFmt) {
  return !pixFmt || !/10|12|16/.test(pixFmt);
}

function isNativeBrowserCandidate(fileName, mediaInfo) {
  const extOk = /\.(mp4|webm|m4v|mov|mkv)$/i.test(fileName || '');
  if (!extOk) return false;
  const videoOk = BROWSER_VIDEO_CODECS.has(mediaInfo.videoCodec) && isEightBitPixFmt(mediaInfo.pixFmt);
  if (!videoOk) return false;
  if (mediaInfo.audioTracks.length === 0) return true;
  const defaultTrack = mediaInfo.audioTracks.find((t) => t.isDefault) || mediaInfo.audioTracks[0];
  return BROWSER_AUDIO_CODECS.has(defaultTrack.codec);
}

function killRoomProcess(roomId) {
  const key = String(roomId || '').toUpperCase();
  const session = roomStreams.get(key);
  if (!session) return;

  if (session.cleanupTimer) {
    clearTimeout(session.cleanupTimer);
    session.cleanupTimer = null;
  }
  session.ended = true;
  if (session.ff && !session.ff.killed) {
    try {
      session.ff.kill('SIGKILL');
    } catch {
      // Ignore already exited
    }
  }
  for (const sub of session.subscribers) {
    sub.closed = true;
    if (!sub.res.writableEnded) {
      try {
        sub.res.end();
      } catch {
        // Ignore
      }
    }
  }
  session.subscribers.clear();
  session.initChunks = [];
  roomStreams.delete(key);
}

function cleanupRoomTranscode(roomId) {
  const key = String(roomId || '').toUpperCase();
  killRoomProcess(key);
  closeBridge(key);

  const info = roomMediaInfo.get(key);
  if (info?.cachedSubtitles) {
    info.cachedSubtitles.clear();
  }
  roomMediaInfo.delete(key);
}

function shutdownAllTranscodes() {
  for (const key of Array.from(roomStreams.keys())) {
    cleanupRoomTranscode(key);
  }
  for (const key of Array.from(roomMediaInfo.keys())) {
    cleanupRoomTranscode(key);
  }
}

// Host registers local file via Zero-Disk Source Bridge and probes headers (~1s, 0 bytes saved to disk)
router.post('/:roomId/bridge/register', authMiddleware, async (req, res) => {
  try {
    const roomId = req.params.roomId.toUpperCase();
    const access = await verifyRoomParticipant(roomId, req.user.id, { hostOnly: true });
    if (!access.ok) {
      return res.status(access.status).json({ error: access.error });
    }

    const { fileName, fileSize, mimeType, socketId } = req.body || {};
    if (!fileSize || Number(fileSize) <= 0) {
      return res.status(400).json({ error: 'Valid fileSize is required' });
    }

    cleanupRoomTranscode(roomId);

    const bridge = createBridge({
      roomId,
      hostUserId: req.user.id,
      hostSocketId: socketId || null,
      fileName,
      fileSize: Number(fileSize),
      mimeType
    });

    const port = req.socket?.localPort || Number(process.env.PORT || 5000);
    const sourceUrl = `http://127.0.0.1:${port}/api/rooms/${roomId}/bridge/${bridge.bridgeId}/stream?secret=${bridge.secret}`;

    const mediaInfo = await probeMediaInfo(sourceUrl);

    // Bridge may have been closed if host switched file mid-probe
    if (bridge.closed || getBridge(roomId)?.bridgeId !== bridge.bridgeId) {
      return res.status(409).json({ error: 'Movie selection was superseded' });
    }

    roomMediaInfo.set(roomId, {
      bridgeId: bridge.bridgeId,
      sourceUrl,
      fileName: bridge.fileName,
      ...mediaInfo,
      cachedSubtitles: new Map()
    });

    const browserPlayable = isNativeBrowserCandidate(bridge.fileName, mediaInfo);

    return res.json({
      ok: true,
      bridgeId: bridge.bridgeId,
      streamUrl: `/api/rooms/${roomId}/transcode-stream`,
      duration: mediaInfo.duration,
      videoCodec: mediaInfo.videoCodec,
      pixFmt: mediaInfo.pixFmt,
      width: mediaInfo.width,
      height: mediaInfo.height,
      audioTracks: mediaInfo.audioTracks,
      subtitleTracks: mediaInfo.subtitleTracks,
      browserPlayable
    });
  } catch (err) {
    console.error('Bridge register error:', err);
    return res.status(500).json({ error: 'Failed to inspect movie file' });
  }
});

// Host uploads requested 512 KB byte-range slice into RAM cache (0 bytes stored on disk)
router.post(
  '/:roomId/bridge/:bridgeId/chunk',
  authMiddleware,
  express.raw({ type: () => true, limit: '4mb' }),
  async (req, res) => {
    const roomId = req.params.roomId.toUpperCase();
    const { bridgeId } = req.params;
    const reqId = String(req.query.reqId || '');

    const bridge = getBridge(roomId);
    if (!bridge || bridge.bridgeId !== bridgeId || bridge.hostUserId !== req.user.id) {
      return res.status(404).json({ error: 'Bridge session not found' });
    }

    if (!reqId || !Buffer.isBuffer(req.body)) {
      return res.status(400).json({ error: 'Missing reqId or binary payload' });
    }

    const ok = resolveBridgeChunk(roomId, bridgeId, reqId, req.body);
    return res.json({ ok });
  }
);

router.post('/:roomId/bridge/:bridgeId/fail', authMiddleware, (req, res) => {
  const roomId = req.params.roomId.toUpperCase();
  const { bridgeId } = req.params;
  const bridge = getBridge(roomId);
  if (!bridge || bridge.bridgeId !== bridgeId || bridge.hostUserId !== req.user.id) {
    return res.status(404).json({ ok: false });
  }
  const { reqId, reason } = req.body || {};
  failBridgeChunk(roomId, bridgeId, reqId, reason);
  return res.json({ ok: true });
});

// Internal loopback HTTP Range endpoint consumed by FFmpeg
router.get('/:roomId/bridge/:bridgeId/stream', serveBridgeStream);
router.head('/:roomId/bridge/:bridgeId/stream', serveBridgeStream);

// Get detected audio & subtitle tracks for a room
router.get('/:roomId/audio-tracks', authMiddleware, async (req, res) => {
  const roomId = req.params.roomId.toUpperCase();
  const access = await verifyRoomParticipant(roomId, req.user.id);
  if (!access.ok) {
    return res.status(access.status).json({ error: access.error });
  }
  const info = roomMediaInfo.get(roomId);
  if (!info) {
    return res.json({ audioTracks: [], subtitleTracks: [] });
  }
  return res.json({
    audioTracks: info.audioTracks,
    subtitleTracks: info.subtitleTracks || [],
    videoCodec: info.videoCodec,
    duration: info.duration
  });
});

// Extract embedded text subtitle track on-demand into WebVTT (cached in RAM)
router.get('/:roomId/subtitle/:subIdx', async (req, res) => {
  const token = req.query.token || (req.headers.authorization || '').replace('Bearer ', '');
  if (!token) return res.status(401).json({ error: 'Authentication required' });

  let user;
  try {
    user = verifyToken(token);
  } catch {
    return res.status(401).json({ error: 'Invalid token' });
  }

  const roomId = req.params.roomId.toUpperCase();
  const access = await verifyRoomParticipant(roomId, user.id);
  if (!access.ok) {
    return res.status(access.status).json({ error: access.error });
  }

  const info = roomMediaInfo.get(roomId);
  const subIdx = Math.max(0, Number(req.params.subIdx || 0));
  if (!info || !info.sourceUrl) {
    return res.status(404).json({ error: 'Media source not active' });
  }
  if (!info.subtitleTracks || subIdx >= info.subtitleTracks.length) {
    return res.status(404).json({ error: 'Subtitle track not found' });
  }

  if (info.cachedSubtitles.has(subIdx)) {
    res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
    return res.send(info.cachedSubtitles.get(subIdx));
  }

  const args = [
    '-rw_timeout', '30000000',
    '-seekable', '1',
    '-i', info.sourceUrl,
    '-map', `0:s:${subIdx}`,
    '-f', 'webvtt',
    'pipe:1'
  ];

  const ff = spawn(ffmpegPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  const chunks = [];
  let closed = false;

  req.on('close', () => {
    closed = true;
    if (!ff.killed) ff.kill('SIGKILL');
  });

  ff.stdout.on('data', (chunk) => chunks.push(chunk));
  ff.stderr.on('data', () => {});

  ff.on('close', (code) => {
    if (closed) return;
    if (code !== 0 || chunks.length === 0) {
      return res.status(502).json({ error: 'Failed to extract embedded subtitle track' });
    }
    const vtt = Buffer.concat(chunks).toString('utf8');
    info.cachedSubtitles.set(subIdx, vtt);
    res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
    return res.send(vtt);
  });
});

// Live on-the-fly FFmpeg stream reading from Zero-Disk Source Bridge (?start=0&audio=0&copyHevc=0)
router.get('/:roomId/transcode-stream', async (req, res) => {
  const token = req.query.token || (req.headers.authorization || '').replace('Bearer ', '');
  if (!token) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  let user;
  try {
    user = verifyToken(token);
  } catch {
    return res.status(401).json({ error: 'Invalid token' });
  }

  const roomId = req.params.roomId.toUpperCase();
  const access = await verifyRoomParticipant(roomId, user.id);
  if (!access.ok) {
    return res.status(access.status).json({ error: access.error });
  }

  const info = roomMediaInfo.get(roomId);
  const bridge = getBridge(roomId);
  if (!info || !bridge || bridge.closed) {
    return res.status(404).json({ error: 'Live movie bridge is not active. Please re-select the movie.' });
  }

  const startSec = Math.max(0, Number(req.query.start || 0));
  const audioIdx = Math.max(0, Number(req.query.audio || 0));
  const allowHevcCopy = req.query.copyHevc === '1';

  if (info.audioTracks.length > 0 && audioIdx >= info.audioTracks.length) {
    return res.status(404).json({ error: `Requested audio track #${audioIdx + 1} is not present in this file.` });
  }

  const canCopyH264 = info.videoCodec === 'h264' && isEightBitPixFmt(info.pixFmt);
  const canCopyHevc = allowHevcCopy && info.videoCodec === 'hevc' && isEightBitPixFmt(info.pixFmt);
  const canCopyVideo = canCopyH264 || canCopyHevc;
  const selectedAudio = info.audioTracks[audioIdx];
  const canCopyAudio = canCopyVideo && selectedAudio?.codec === 'aac';

  const isLowCpuServer = os.cpus().length <= 2 || Boolean(process.env.RENDER || process.env.LOW_CPU_MODE === 'true');

  const videoArgs = canCopyVideo
    ? ['-c:v', 'copy']
    : isLowCpuServer
    ? [
        '-threads', '0',
        '-c:v', 'libx264',
        '-preset', 'ultrafast',
        '-tune', 'zerolatency',
        '-crf', '24',
        '-maxrate', '1600k',
        '-bufsize', '3M',
        '-g', '48',
        '-pix_fmt', 'yuv420p',
        '-vf', "scale='min(854,iw)':-2"
      ]
    : [
        '-threads', '0',
        '-c:v', 'libx264',
        '-preset', 'superfast',
        '-crf', '20',
        '-maxrate', '8M',
        '-bufsize', '14M',
        '-g', '48',
        '-pix_fmt', 'yuv420p',
        '-vf', "scale='min(1920,iw)':-2"
      ];

  const audioArgs =
    info.audioTracks.length > 0
      ? canCopyAudio
        ? ['-map', `0:a:${audioIdx}`, '-c:a', 'copy']
        : ['-map', `0:a:${audioIdx}`, '-c:a', 'aac', '-b:a', '192k', '-ac', '2']
      : ['-an'];

  const streamKey = `${startSec}:${audioIdx}:${canCopyVideo ? 'copy' : 'x264'}`;
  let session = roomStreams.get(roomId);

  // If a different timestamp/track or explicit refresh is requested, replace the previous shared FFmpeg stream
  if (session && (session.streamKey !== streamKey || session.ended || req.query.refresh === '1')) {
    killRoomProcess(roomId);
    session = null;
  }

  if (!session) {
    const args = [
      '-rw_timeout', '30000000',
      '-seekable', '1',
      ...(startSec > 0 ? ['-ss', String(startSec)] : []),
      ...(startSec > 0 && canCopyVideo ? ['-noaccurate_seek'] : []),
      '-i', info.sourceUrl,
      '-map', `0:${info.videoStreamIndex}`,
      ...audioArgs,
      ...videoArgs,
      '-avoid_negative_ts', 'make_zero',
      '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
      '-frag_duration', '500000',
      '-f', 'mp4',
      'pipe:1'
    ];

    const ff = spawn(ffmpegPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    session = {
      streamKey,
      ff,
      canCopyVideo,
      hasFirstChunk: false,
      initChunks: [],
      initChunksBytes: 0,
      subscribers: new Set(),
      ended: false,
      errorMsg: null,
      stderrTail: '',
      cleanupTimer: null
    };
    roomStreams.set(roomId, session);

    const checkFlowControl = () => {
      if (session.ended || ff.killed) return;
      const activeSubs = Array.from(session.subscribers).filter((s) => !s.closed);
      if (activeSubs.length > 0 && activeSubs.every((s) => s.paused)) {
        ff.stdout.pause();
      } else {
        ff.stdout.resume();
      }
    };
    session.checkFlowControl = checkFlowControl;

    ff.stdout.on('data', (chunk) => {
      if (session.ended) return;
      session.hasFirstChunk = true;

      if (session.initChunksBytes < 12 * 1024 * 1024) {
        session.initChunks.push(chunk);
        session.initChunksBytes += chunk.length;
      }

      for (const sub of session.subscribers) {
        if (sub.closed || sub.res.destroyed) continue;
        if (!sub.headersSent) {
          sub.headersSent = true;
          sub.res.writeHead(200, {
            'Content-Type': 'video/mp4',
            'Cache-Control': 'no-store, no-cache',
            'Access-Control-Allow-Origin': sub.origin || '*',
            'Access-Control-Allow-Credentials': 'true',
            'Access-Control-Expose-Headers': 'X-Video-Mode',
            'Cross-Origin-Resource-Policy': 'cross-origin',
            'X-Video-Mode': canCopyVideo ? 'copy' : 'transcode'
          });
        }
        const ok = sub.res.write(chunk);
        if (!ok) {
          sub.paused = true;
        }
      }
      checkFlowControl();
    });

    ff.stderr.on('data', (chunk) => {
      const str = chunk.toString();
      session.stderrTail = (session.stderrTail + str).slice(-1200);
    });

    ff.on('close', (code) => {
      session.ended = true;
      if (roomStreams.get(roomId) === session) {
        roomStreams.delete(roomId);
      }
      for (const sub of session.subscribers) {
        if (sub.closed) continue;
        if (!sub.headersSent) {
          sub.res.status(502).json({
            error: `Live stream initialization failed (exit ${code}): ${session.stderrTail.split('\n').slice(-2).join(' ')}`
          });
        } else if (!sub.res.writableEnded) {
          sub.res.end();
        }
        sub.closed = true;
      }
      session.subscribers.clear();
    });

    ff.on('error', (err) => {
      session.ended = true;
      if (roomStreams.get(roomId) === session) {
        roomStreams.delete(roomId);
      }
      for (const sub of session.subscribers) {
        if (sub.closed) continue;
        if (!sub.headersSent) {
          sub.res.status(500).json({ error: `FFmpeg execution error: ${err.message}` });
        } else if (!sub.res.writableEnded) {
          sub.res.destroy(err);
        }
        sub.closed = true;
      }
      session.subscribers.clear();
    });
  }

  // Cancel pending idle kill if a subscriber reconnects within grace period
  if (session.cleanupTimer) {
    clearTimeout(session.cleanupTimer);
    session.cleanupTimer = null;
  }

  const sub = {
    res,
    origin: req.headers.origin || '*',
    headersSent: false,
    paused: false,
    closed: false
  };

  session.subscribers.add(sub);

  // Immediately replay cached ftyp+moov + initial chunks if FFmpeg already started emitting
  if (session.hasFirstChunk && session.initChunks.length > 0) {
    sub.headersSent = true;
    res.writeHead(200, {
      'Content-Type': 'video/mp4',
      'Cache-Control': 'no-store, no-cache',
      'Access-Control-Allow-Origin': sub.origin,
      'Access-Control-Allow-Credentials': 'true',
      'Access-Control-Expose-Headers': 'X-Video-Mode',
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'X-Video-Mode': session.canCopyVideo ? 'copy' : 'transcode'
    });
    for (const buf of session.initChunks) {
      if (sub.closed || res.destroyed) break;
      if (!res.write(buf)) {
        sub.paused = true;
      }
    }
    session.checkFlowControl?.();
  }

  res.on('drain', () => {
    sub.paused = false;
    session.checkFlowControl?.();
  });

  res.on('error', () => {
    sub.closed = true;
    session.subscribers.delete(sub);
    session.checkFlowControl?.();
  });

  req.on('close', () => {
    sub.closed = true;
    session.subscribers.delete(sub);
    session.checkFlowControl?.();
    if (session.subscribers.size === 0 && !session.ended) {
      session.cleanupTimer = setTimeout(() => {
        if (session.subscribers.size === 0 && roomStreams.get(roomId) === session) {
          killRoomProcess(roomId);
        }
      }, 3000);
    }
  });
});

module.exports = {
  transcodeRouter: router,
  cleanupRoomTranscode,
  purgeTranscodeTempDir,
  shutdownAllTranscodes
};
