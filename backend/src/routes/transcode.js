const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
let ffmpegPath = 'ffmpeg';
try {
  const installerPath = require('@ffmpeg-installer/ffmpeg').path;
  if (installerPath && fs.existsSync(installerPath)) {
    ffmpegPath = installerPath;
  }
} catch {
  ffmpegPath = 'ffmpeg';
}
const { authMiddleware, verifyToken } = require('../middleware/auth');

const router = express.Router();

const transcodeDir = path.join(__dirname, '../../uploads/transcode');
fs.mkdirSync(transcodeDir, { recursive: true });

// Track active source metadata, files, and ffmpeg processes per room
const roomMediaInfo = new Map(); // roomId -> { filePath, videoCodec, audioTracks }
const roomProcesses = new Map();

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
  und: 'Unknown'
};

function normalizeLanguage(code) {
  if (!code) return 'Unknown';
  const clean = code.trim().toLowerCase();
  return LANG_MAP[clean] || clean.charAt(0).toUpperCase() + clean.slice(1);
}

/**
 * Probes an MKV/MP4 file using ffmpeg -i stderr output to extract video codec
 * and all embedded audio tracks (index, language, codec, channels).
 */
function probeMediaInfo(filePath) {
  return new Promise((resolve) => {
    const ff = spawn(ffmpegPath, ['-i', filePath], { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    ff.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });

    ff.on('close', () => {
      let videoCodec = 'unknown';
      const videoMatch = stderr.match(/Stream #\d+:\d+(?:\([^)]*\))?:\s*Video:\s*([a-zA-Z0-9_]+)/i);
      if (videoMatch) {
        videoCodec = videoMatch[1].toLowerCase();
      }

      const audioTracks = [];
      const lines = stderr.split(/\r?\n/);
      let audioIdx = 0;

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const audioMatch = line.match(/Stream #\d+:(\d+)(?:\(([^)]*)\))?:\s*Audio:\s*([^,\r\n]+)(?:,\s*([^,\r\n]+))?(?:,\s*([^,\r\n]+))?/i);
        if (audioMatch) {
          const langCode = audioMatch[2] || '';
          const codec = (audioMatch[3] || '').trim().split(' ')[0].toLowerCase();
          const channels = (audioMatch[5] || '').trim();
          let title = '';

          // Check following metadata lines for a custom track title
          for (let j = i + 1; j < Math.min(i + 5, lines.length); j++) {
            if (/^\s*Stream #/i.test(lines[j])) break;
            const titleMatch = lines[j].match(/^\s*title\s*:\s*(.+)$/i);
            if (titleMatch) {
              title = titleMatch[1].trim();
              break;
            }
          }

          const language = normalizeLanguage(langCode);
          const displayLabel =
            language !== 'Unknown'
              ? language
              : title || `Track ${audioIdx + 1}`;

          audioTracks.push({
            index: audioIdx,
            streamIndex: Number(audioMatch[1]),
            langCode: langCode || 'und',
            language: displayLabel,
            title,
            codec,
            channels
          });
          audioIdx++;
        }
      }

      resolve({ videoCodec, audioTracks });
    });

    ff.on('error', () => {
      resolve({ videoCodec: 'unknown', audioTracks: [] });
    });
  });
}

function cleanupRoomTranscode(roomId) {
  const key = (roomId || '').toUpperCase();
  const proc = roomProcesses.get(key);
  if (proc && !proc.killed) {
    proc.kill('SIGKILL');
  }
  roomProcesses.delete(key);

  const info = roomMediaInfo.get(key);
  if (info?.filePath && fs.existsSync(info.filePath)) {
    fs.unlink(info.filePath, () => {});
  }
  roomMediaInfo.delete(key);
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, transcodeDir),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname || '.mkv').toLowerCase();
    cb(null, `${req.params.roomId.toUpperCase()}_${Date.now()}${ext}`);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 * 1024 }
});

// Chunked upload for large MKV/HEVC files (bypasses 413/timeout proxy limits in Codespaces/Nginx)
const chunkUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 }
});

router.post('/:roomId/transcode-chunk', authMiddleware, chunkUpload.single('chunk'), (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No chunk data provided' });
    }
    const roomId = req.params.roomId.toUpperCase();
    const uploadId = String(req.body.uploadId || 'default').replace(/[^a-zA-Z0-9_-]/g, '');
    const chunkIndex = Number(req.body.chunkIndex || 0);
    const partPath = path.join(transcodeDir, `${roomId}_${uploadId}.part`);

    if (chunkIndex === 0) {
      cleanupRoomTranscode(roomId);
      if (fs.existsSync(partPath)) fs.unlinkSync(partPath);
    }

    fs.appendFileSync(partPath, req.file.buffer);
    return res.json({ ok: true, chunkIndex });
  } catch (err) {
    console.error('Transcode chunk error:', err);
    return res.status(500).json({ error: 'Chunk upload failed' });
  }
});

router.post('/:roomId/transcode-complete', authMiddleware, async (req, res) => {
  try {
    const roomId = req.params.roomId.toUpperCase();
    const uploadId = String(req.body.uploadId || 'default').replace(/[^a-zA-Z0-9_-]/g, '');
    const ext = path.extname(req.body.filename || '.mkv').toLowerCase() || '.mkv';
    const partPath = path.join(transcodeDir, `${roomId}_${uploadId}.part`);
    const finalPath = path.join(transcodeDir, `${roomId}_${Date.now()}${ext}`);

    if (!fs.existsSync(partPath)) {
      return res.status(404).json({ error: 'Uploaded file parts not found' });
    }

    fs.renameSync(partPath, finalPath);
    const mediaInfo = await probeMediaInfo(finalPath);

    roomMediaInfo.set(roomId, {
      filePath: finalPath,
      videoCodec: mediaInfo.videoCodec,
      audioTracks: mediaInfo.audioTracks
    });

    return res.json({
      ok: true,
      streamUrl: `/api/rooms/${roomId}/transcode-stream`,
      videoCodec: mediaInfo.videoCodec,
      audioTracks: mediaInfo.audioTracks
    });
  } catch (err) {
    console.error('Transcode complete error:', err);
    return res.status(500).json({ error: 'Failed to finalize transcode file' });
  }
});

// Host uploads MKV/multi-audio/HEVC file and probes all embedded audio tracks
router.post('/:roomId/transcode-source', authMiddleware, upload.single('movie'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No movie file provided' });
    }
    const roomId = req.params.roomId.toUpperCase();
    cleanupRoomTranscode(roomId);

    const mediaInfo = await probeMediaInfo(req.file.path);
    roomMediaInfo.set(roomId, {
      filePath: req.file.path,
      videoCodec: mediaInfo.videoCodec,
      audioTracks: mediaInfo.audioTracks
    });

    return res.json({
      ok: true,
      streamUrl: `/api/rooms/${roomId}/transcode-stream`,
      videoCodec: mediaInfo.videoCodec,
      audioTracks: mediaInfo.audioTracks
    });
  } catch (err) {
    console.error('Transcode upload error:', err);
    return res.status(500).json({ error: 'Failed to prepare live transcode' });
  }
});

// Get detected audio tracks for a room
router.get('/:roomId/audio-tracks', authMiddleware, (req, res) => {
  const roomId = req.params.roomId.toUpperCase();
  const info = roomMediaInfo.get(roomId);
  if (!info) {
    return res.json({ audioTracks: [] });
  }
  return res.json({ audioTracks: info.audioTracks, videoCodec: info.videoCodec });
});

// Live on-the-fly FFmpeg stream with explicit audio track mapping (?start=0&audio=0)
router.get('/:roomId/transcode-stream', (req, res) => {
  const token = req.query.token || (req.headers.authorization || '').replace('Bearer ', '');
  if (!token) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  try {
    verifyToken(token);
  } catch {
    return res.status(401).json({ error: 'Invalid token' });
  }

  const roomId = req.params.roomId.toUpperCase();
  const info = roomMediaInfo.get(roomId);
  if (!info || !fs.existsSync(info.filePath)) {
    return res.status(404).json({ error: 'Transcode source not found' });
  }

  const startSec = Math.max(0, Number(req.query.start || 0));
  const audioIdx = Math.max(0, Number(req.query.audio || 0));

  if (info.audioTracks.length > 0 && audioIdx >= info.audioTracks.length) {
    return res.status(404).json({ error: `Requested audio track #${audioIdx + 1} is not present in this file.` });
  }

  res.writeHead(200, {
    'Content-Type': 'video/mp4',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive'
  });

  // If video is already H.264 (like x264 MKV), copy video stream directly (0% video CPU, 100% original quality!)
  const canCopyVideo = info.videoCodec === 'h264';

  const args = [
    ...(startSec > 0 ? ['-ss', String(startSec)] : []),
    '-i', info.filePath,
    '-map', '0:v:0',
    '-map', `0:a:${audioIdx}`,
    ...(canCopyVideo
      ? ['-c:v', 'copy']
      : [
          '-threads', '0',
          '-c:v', 'libx264',
          '-preset', 'superfast',
          '-crf', '18',
          '-maxrate', '10M',
          '-bufsize', '16M',
          '-g', '48',
          '-pix_fmt', 'yuv420p',
          '-vf', "scale='min(1920,iw)':-2"
        ]),
    '-c:a', 'aac',
    '-b:a', '192k',
    '-ac', '2',
    '-avoid_negative_ts', 'make_zero',
    '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
    '-frag_duration', '500000',
    '-f', 'mp4',
    'pipe:1'
  ];

  const prevProc = roomProcesses.get(roomId);
  if (prevProc && !prevProc.killed) {
    prevProc.kill('SIGKILL');
  }

  const ff = spawn(ffmpegPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  roomProcesses.set(roomId, ff);
  ff.stdout.pipe(res);

  ff.stderr.on('data', () => {
    // Drain stderr so ffmpeg never blocks
  });

  req.on('close', () => {
    if (!ff.killed) {
      ff.kill('SIGKILL');
    }
    if (roomProcesses.get(roomId) === ff) {
      roomProcesses.delete(roomId);
    }
  });
});

module.exports = {
  transcodeRouter: router,
  cleanupRoomTranscode
};
