const express = require('express');
const crypto = require('crypto');
const { v4: uuidv4 } = require('uuid');
const { getPool, isMemoryMode, memoryStore } = require('../config/db');
const { authMiddleware } = require('../middleware/auth');

const router = express.Router();

function generateRoomId() {
  return crypto.randomBytes(4).toString('hex').toUpperCase(); // e.g. 8-char unique ID
}

function generateInviteToken() {
  return crypto.randomBytes(16).toString('hex');
}

// Create a private movie room (host only, max 2 participants)
router.post('/create', authMiddleware, async (req, res) => {
  try {
    const roomId = generateRoomId();
    const inviteToken = generateInviteToken();
    const roomName = (req.body.room_name || 'Private Movie Night').trim().slice(0, 120);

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

// Validate and fetch room details (requires valid invite token for private access if not host)
router.get('/:roomId', authMiddleware, async (req, res) => {
  try {
    const { roomId } = req.params;
    const { token: inviteToken } = req.query;

    let room = null;
    if (isMemoryMode()) {
      room = memoryStore.rooms.get(roomId.toUpperCase()) || memoryStore.rooms.get(roomId);
    } else {
      const pool = getPool();
      const [rows] = await pool.query('SELECT * FROM rooms WHERE id = ?', [roomId.toUpperCase()]);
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

    // Enforce max 2 participants
    if (!isHost && room.guest_id && room.guest_id !== req.user.id) {
      return res.status(403).json({ error: 'Room is full (maximum 2 participants allowed)' });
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

// Get recently watched sessions for the authenticated user
router.get('/history/recent', authMiddleware, async (req, res) => {
  try {
    if (isMemoryMode()) {
      const userSessions = memoryStore.sessions
        .filter((s) => s.user_id === req.user.id)
        .sort((a, b) => new Date(b.watched_at) - new Date(a.watched_at))
        .slice(0, 10);
      return res.json({ sessions: userSessions });
    }

    const pool = getPool();
    const [rows] = await pool.query(
      'SELECT id, room_id, partner_name, movie_title, duration_watched, watched_at FROM watch_sessions WHERE user_id = ? ORDER BY watched_at DESC LIMIT 10',
      [req.user.id]
    );
    return res.json({ sessions: rows });
  } catch (err) {
    console.error('Recent sessions error:', err);
    return res.status(500).json({ error: 'Failed to fetch recent sessions' });
  }
});

// Record a watch session entry
router.post('/:roomId/session', authMiddleware, async (req, res) => {
  try {
    const { roomId } = req.params;
    const { partner_name, movie_title, duration_watched } = req.body;
    const id = uuidv4();

    if (isMemoryMode()) {
      memoryStore.sessions.push({
        id,
        room_id: roomId,
        user_id: req.user.id,
        partner_name: partner_name || 'Friend',
        movie_title: movie_title || 'Untitled Movie',
        duration_watched: Number(duration_watched || 0),
        watched_at: new Date()
      });
    } else {
      const pool = getPool();
      await pool.query(
        'INSERT INTO watch_sessions (id, room_id, user_id, partner_name, movie_title, duration_watched) VALUES (?, ?, ?, ?, ?, ?)',
        [id, roomId, req.user.id, partner_name || 'Friend', movie_title || 'Untitled Movie', Number(duration_watched || 0)]
      );
    }

    return res.status(201).json({ ok: true });
  } catch (err) {
    console.error('Record session error:', err);
    return res.status(500).json({ error: 'Failed to record session' });
  }
});

module.exports = router;
