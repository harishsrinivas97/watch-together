const express = require('express');
const crypto = require('crypto');
const { v4: uuidv4 } = require('uuid');
const { getPool, isMemoryMode, memoryStore } = require('../config/db');
const { authMiddleware } = require('../middleware/auth');
const { cleanupRoomTranscode } = require('./transcode');

const router = express.Router();

// Optional reference to active Socket.IO room state (set by signaling.js)
let activeRoomsRef = null;
function setActiveRoomsRef(ref) {
  activeRoomsRef = ref;
}

function generateRoomId() {
  return crypto.randomBytes(4).toString('hex').toUpperCase();
}

function generateInviteToken() {
  return crypto.randomBytes(16).toString('hex');
}

// Runtime WebRTC ICE/TURN configuration endpoint (no frontend rebuild required when deploying)
router.get('/rtc-config', authMiddleware, async (_req, res) => {
  const iceServers = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' }
  ];

  // Optional custom TURN server configured via backend environment
  if (process.env.TURN_URL) {
    iceServers.push({
      urls: process.env.TURN_URL.split(',').map((u) => u.trim()),
      username: process.env.TURN_USERNAME || '',
      credential: process.env.TURN_PASSWORD || ''
    });
  }

  // Optional dynamic Metered TURN credentials (if METERED_DOMAIN & METERED_API_KEY are configured)
  if (process.env.METERED_DOMAIN && process.env.METERED_API_KEY) {
    try {
      const resp = await fetch(
        `https://${process.env.METERED_DOMAIN}/api/v1/turn/credentials?apiKey=${encodeURIComponent(
          process.env.METERED_API_KEY
        )}`
      );
      if (resp.ok) {
        const meteredServers = await resp.json();
        if (Array.isArray(meteredServers)) {
          iceServers.push(...meteredServers);
        }
      }
    } catch {
      // Fallback gracefully if Metered API is unreachable
    }
  }

  // Fallback public OpenRelay TURN servers when no private TURN is configured
  if (!process.env.TURN_URL && !process.env.METERED_API_KEY) {
    iceServers.push(
      {
        urls: 'turn:openrelay.metered.ca:80',
        username: 'openrelayproject',
        credential: 'openrelayproject'
      },
      {
        urls: 'turn:openrelay.metered.ca:443',
        username: 'openrelayproject',
        credential: 'openrelayproject'
      },
      {
        urls: 'turns:openrelay.metered.ca:443?transport=tcp',
        username: 'openrelayproject',
        credential: 'openrelayproject'
      }
    );
  }

  return res.json({
    iceServers,
    iceCandidatePoolSize: 10
  });
});

// Create a private movie room (host only, max 2 participants)
router.post('/create', authMiddleware, async (req, res) => {
  try {
    const roomId = generateRoomId();
    const inviteToken = generateInviteToken();
    const roomName = String(req.body?.room_name || 'Private Movie Night').trim().slice(0, 120) || 'Private Movie Night';

    const room = {
      id: roomId,
      invite_token: inviteToken,
      host_id: req.user.id,
      guest_id: null,
      room_name: roomName,
      movie_title: null,
      movie_duration: null,
      movie_size: null,
      movie_type: null,
      status: 'waiting',
      created_at: new Date()
    };

    if (isMemoryMode()) {
      memoryStore.rooms.set(roomId, room);
    } else {
      const pool = getPool();
      await pool.query(
        'INSERT INTO rooms (id, invite_token, host_id, room_name, status) VALUES (?, ?, ?, ?, ?)',
        [room.id, room.invite_token, room.host_id, room.room_name, room.status]
      );
    }

    return res.status(201).json({
      room: {
        id: room.id,
        invite_token: room.invite_token,
        host_id: room.host_id,
        room_name: room.room_name,
        status: room.status
      }
    });
  } catch (err) {
    console.error('Create room error:', err);
    return res.status(500).json({ error: 'Failed to create room' });
  }
});

// List active/waiting rooms hosted or joined by current user
router.get('/my/list', authMiddleware, async (req, res) => {
  try {
    if (isMemoryMode()) {
      const list = Array.from(memoryStore.rooms.values())
        .filter((r) => r.status !== 'closed' && (r.host_id === req.user.id || r.guest_id === req.user.id))
        .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
        .slice(0, 10)
        .map((r) => ({
          id: r.id,
          room_name: r.room_name,
          movie_title: r.movie_title,
          status: r.status,
          is_host: r.host_id === req.user.id,
          invite_token: r.host_id === req.user.id ? r.invite_token : undefined,
          created_at: r.created_at
        }));
      return res.json({ rooms: list });
    }

    const pool = getPool();
    const [rows] = await pool.query(
      `SELECT id, room_name, movie_title, status, host_id, invite_token, created_at
       FROM rooms
       WHERE status != 'closed' AND (host_id = ? OR guest_id = ?)
       ORDER BY created_at DESC LIMIT 10`,
      [req.user.id, req.user.id]
    );

    const rooms = rows.map((r) => ({
      id: r.id,
      room_name: r.room_name,
      movie_title: r.movie_title,
      status: r.status,
      is_host: r.host_id === req.user.id,
      invite_token: r.host_id === req.user.id ? r.invite_token : undefined,
      created_at: r.created_at
    }));
    return res.json({ rooms });
  } catch (err) {
    console.error('List my rooms error:', err);
    return res.status(500).json({ error: 'Failed to fetch rooms' });
  }
});

// Get recently watched sessions for the authenticated user
router.get('/history/recent', authMiddleware, async (req, res) => {
  try {
    if (isMemoryMode()) {
      const userSessions = memoryStore.sessions
        .filter((s) => s.user_id === req.user.id)
        .sort((a, b) => new Date(b.watched_at) - new Date(a.watched_at))
        .slice(0, 12);
      return res.json({ sessions: userSessions });
    }

    const pool = getPool();
    const [rows] = await pool.query(
      'SELECT id, room_id, partner_name, movie_title, duration_watched, watched_at FROM watch_sessions WHERE user_id = ? ORDER BY watched_at DESC LIMIT 12',
      [req.user.id]
    );
    return res.json({ sessions: rows });
  } catch (err) {
    console.error('Recent sessions error:', err);
    return res.status(500).json({ error: 'Failed to fetch recent sessions' });
  }
});

// Delete a watch history entry
router.delete('/history/:sessionId', authMiddleware, async (req, res) => {
  try {
    const { sessionId } = req.params;
    if (isMemoryMode()) {
      const idx = memoryStore.sessions.findIndex((s) => s.id === sessionId && s.user_id === req.user.id);
      if (idx !== -1) memoryStore.sessions.splice(idx, 1);
      return res.json({ ok: true });
    }
    const pool = getPool();
    await pool.query('DELETE FROM watch_sessions WHERE id = ? AND user_id = ?', [sessionId, req.user.id]);
    return res.json({ ok: true });
  } catch (err) {
    console.error('Delete session error:', err);
    return res.status(500).json({ error: 'Failed to remove session' });
  }
});

// Validate and fetch room details (requires valid invite token for private access if not host)
router.get('/:roomId', authMiddleware, async (req, res) => {
  try {
    const roomId = req.params.roomId.toUpperCase();
    const { token: inviteToken } = req.query;

    let room = null;
    if (isMemoryMode()) {
      room = memoryStore.rooms.get(roomId) || null;
    } else {
      const pool = getPool();
      const [rows] = await pool.query('SELECT * FROM rooms WHERE id = ?', [roomId]);
      room = rows[0] || null;
    }

    if (!room) {
      return res.status(404).json({ error: 'Room not found' });
    }
    if (room.status === 'closed') {
      return res.status(410).json({ error: 'This movie room has been closed by the host' });
    }

    const isHost = room.host_id === req.user.id;
    const isExistingGuest = room.guest_id === req.user.id;
    const hasValidInvite = inviteToken && inviteToken === room.invite_token;

    if (!isHost && !isExistingGuest && !hasValidInvite) {
      return res.status(403).json({ error: 'Private room: valid invitation link or token is required' });
    }

    // Enforce max 2 active participants: allow taking guest slot with valid invite ONLY if no active guest is connected
    const activeRoom = activeRoomsRef?.get(roomId);
    const activeGuestConnected = Boolean(activeRoom?.guest?.connected && activeRoom.guest.userId !== req.user.id);
    if (!isHost && activeGuestConnected) {
      return res.status(403).json({ error: 'Room is full (maximum 2 participants allowed)' });
    }
    if (!isHost && room.guest_id && room.guest_id !== req.user.id && !hasValidInvite) {
      return res.status(403).json({ error: 'Room is locked to another invited friend' });
    }

    return res.json({
      room: {
        id: room.id,
        invite_token: isHost ? room.invite_token : undefined,
        host_id: room.host_id,
        guest_id: room.guest_id,
        room_name: room.room_name,
        movie_title: room.movie_title,
        movie_duration: room.movie_duration,
        movie_size: room.movie_size,
        movie_type: room.movie_type,
        status: room.status,
        is_host: isHost
      }
    });
  } catch (err) {
    console.error('Get room error:', err);
    return res.status(500).json({ error: 'Failed to retrieve room' });
  }
});

// Host resets guest slot / rotates invite link
router.post('/:roomId/reset-invite', authMiddleware, async (req, res) => {
  try {
    const roomId = req.params.roomId.toUpperCase();
    const newInvite = generateInviteToken();

    if (isMemoryMode()) {
      const room = memoryStore.rooms.get(roomId);
      if (!room) return res.status(404).json({ error: 'Room not found' });
      if (room.host_id !== req.user.id) return res.status(403).json({ error: 'Host only' });
      room.guest_id = null;
      room.invite_token = newInvite;
    } else {
      const pool = getPool();
      const [rows] = await pool.query('SELECT host_id FROM rooms WHERE id = ?', [roomId]);
      if (!rows[0]) return res.status(404).json({ error: 'Room not found' });
      if (rows[0].host_id !== req.user.id) return res.status(403).json({ error: 'Host only' });
      await pool.query('UPDATE rooms SET guest_id = NULL, invite_token = ? WHERE id = ?', [newInvite, roomId]);
    }

    const activeRoom = activeRoomsRef?.get(roomId);
    if (activeRoom?.guest) {
      activeRoom.guest = null;
    }

    return res.json({ ok: true, invite_token: newInvite });
  } catch (err) {
    console.error('Reset invite error:', err);
    return res.status(500).json({ error: 'Failed to reset invite link' });
  }
});

// Host closes a room from Dashboard
router.delete('/:roomId', authMiddleware, async (req, res) => {
  try {
    const roomId = req.params.roomId.toUpperCase();
    if (isMemoryMode()) {
      const room = memoryStore.rooms.get(roomId);
      if (!room) return res.status(404).json({ error: 'Room not found' });
      if (room.host_id !== req.user.id) return res.status(403).json({ error: 'Host only' });
      room.status = 'closed';
      room.closed_at = new Date();
    } else {
      const pool = getPool();
      const [rows] = await pool.query('SELECT host_id FROM rooms WHERE id = ?', [roomId]);
      if (!rows[0]) return res.status(404).json({ error: 'Room not found' });
      if (rows[0].host_id !== req.user.id) return res.status(403).json({ error: 'Host only' });
      await pool.query("UPDATE rooms SET status = 'closed', closed_at = NOW() WHERE id = ?", [roomId]);
    }

    cleanupRoomTranscode(roomId);
    activeRoomsRef?.delete(roomId);
    return res.json({ ok: true });
  } catch (err) {
    console.error('Delete room error:', err);
    return res.status(500).json({ error: 'Failed to close room' });
  }
});

// Record a watch session entry (verified participant)
router.post('/:roomId/session', authMiddleware, async (req, res) => {
  try {
    const roomId = req.params.roomId.toUpperCase();
    const { partner_name, movie_title, duration_watched } = req.body || {};

    let room = null;
    if (isMemoryMode()) {
      room = memoryStore.rooms.get(roomId);
    } else {
      const pool = getPool();
      const [rows] = await pool.query('SELECT host_id, guest_id FROM rooms WHERE id = ?', [roomId]);
      room = rows[0] || null;
    }

    if (!room || (room.host_id !== req.user.id && room.guest_id !== req.user.id)) {
      return res.status(403).json({ error: 'Not authorized to log session for this room' });
    }

    const id = uuidv4();
    const cleanTitle = String(movie_title || 'Untitled Movie').slice(0, 255);
    const cleanPartner = String(partner_name || 'Friend').slice(0, 50);
    const cleanDur = Math.max(0, Number(duration_watched || 0));

    if (isMemoryMode()) {
      memoryStore.sessions.push({
        id,
        room_id: roomId,
        user_id: req.user.id,
        partner_name: cleanPartner,
        movie_title: cleanTitle,
        duration_watched: cleanDur,
        watched_at: new Date()
      });
    } else {
      const pool = getPool();
      await pool.query(
        'INSERT INTO watch_sessions (id, room_id, user_id, partner_name, movie_title, duration_watched) VALUES (?, ?, ?, ?, ?, ?)',
        [id, roomId, req.user.id, cleanPartner, cleanTitle, cleanDur]
      );
    }

    return res.status(201).json({ ok: true });
  } catch (err) {
    console.error('Record session error:', err);
    return res.status(500).json({ error: 'Failed to record session' });
  }
});

module.exports = {
  roomRouter: router,
  setActiveRoomsRef
};
