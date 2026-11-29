const { v4: uuidv4 } = require('uuid');
const { verifyToken } = require('../middleware/auth');
const { getPool, isMemoryMode, memoryStore } = require('../config/db');
const { cleanupRoomTranscode } = require('../routes/transcode');

// Active in-memory room state for real-time signaling, sync & presence
const activeRooms = new Map();

function getOrInitActiveRoom(roomId) {
  if (!activeRooms.has(roomId)) {
    activeRooms.set(roomId, {
      host: null, // { socketId, userId, username, avatar_url, connected, buffering }
      guest: null,
      movieMeta: null, // { title, duration, size, type, thumbnail } — NO local file path!
      audioTracks: [],
      selectedAudioTrack: 0,
      playbackState: {
        isPlaying: false,
        currentTime: 0,
        playbackRate: 1,
        updatedAt: Date.now()
      },
      messages: []
    });
  }
  return activeRooms.get(roomId);
}

async function fetchRoomFromDB(roomId) {
  if (isMemoryMode()) {
    return memoryStore.rooms.get(roomId) || null;
  }
  const pool = getPool();
  const [rows] = await pool.query('SELECT * FROM rooms WHERE id = ?', [roomId]);
  return rows[0] || null;
}

async function updateRoomInDB(roomId, fields) {
  if (isMemoryMode()) {
    const r = memoryStore.rooms.get(roomId);
    if (r) Object.assign(r, fields);
    return;
  }
  const pool = getPool();
  const keys = Object.keys(fields);
  if (keys.length === 0) return;
  const setClause = keys.map((k) => `${k} = ?`).join(', ');
  const values = [...keys.map((k) => fields[k]), roomId];
  await pool.query(`UPDATE rooms SET ${setClause} WHERE id = ?`, values);
}

function setupSocketIO(io) {
  // Authenticate socket connections via JWT
  io.use((socket, next) => {
    const token = socket.handshake.auth?.token;
    if (!token) {
      return next(new Error('Authentication required'));
    }
    try {
      socket.user = verifyToken(token);
      next();
    } catch {
      next(new Error('Invalid token'));
    }
  });

  io.on('connection', (socket) => {
    let currentRoomId = null;
    let currentRole = null; // 'host' | 'guest'

    // Join a private movie room (max 2 participants enforced)
    socket.on('join-room', async ({ roomId, inviteToken }, callback) => {
      try {
        const normalizedId = (roomId || '').toUpperCase();
        const dbRoom = await fetchRoomFromDB(normalizedId);

        if (!dbRoom) {
          return callback?.({ error: 'Room not found' });
        }
        if (dbRoom.status === 'closed') {
          return callback?.({ error: 'This room has been closed by the host' });
        }

        const isHost = dbRoom.host_id === socket.user.id;
        const isExistingGuest = dbRoom.guest_id === socket.user.id;
        const hasValidToken = inviteToken && inviteToken === dbRoom.invite_token;

        if (!isHost && !isExistingGuest && !hasValidToken) {
          return callback?.({ error: 'Invalid invitation link or unauthorized access' });
        }

        const roomState = getOrInitActiveRoom(normalizedId);

        // Enforce 2-participant limit
        if (!isHost) {
          if (dbRoom.guest_id && dbRoom.guest_id !== socket.user.id) {
            return callback?.({ error: 'Room is full (only 2 participants allowed)' });
          }
          if (roomState.guest && roomState.guest.connected && roomState.guest.userId !== socket.user.id) {
            return callback?.({ error: 'Room already has an active friend' });
          }
        }

        currentRoomId = normalizedId;
        currentRole = isHost ? 'host' : 'guest';

        const participantInfo = {
          socketId: socket.id,
          userId: socket.user.id,
          username: socket.user.username,
          avatar_url: socket.user.avatar_url,
          connected: true,
          buffering: false
        };

        if (isHost) {
          roomState.host = participantInfo;
        } else {
          roomState.guest = participantInfo;
          if (!dbRoom.guest_id) {
            await updateRoomInDB(normalizedId, { guest_id: socket.user.id, status: 'active' });
          }
        }

        socket.join(normalizedId);

        // Compute drift-compensated current time for automatic reconnection sync
        const elapsed = roomState.playbackState.isPlaying
          ? ((Date.now() - roomState.playbackState.updatedAt) / 1000) * roomState.playbackState.playbackRate
          : 0;
        const syncedState = {
          ...roomState.playbackState,
          currentTime: roomState.playbackState.currentTime + elapsed
        };

        callback?.({
          ok: true,
          role: currentRole,
          participants: {
            host: roomState.host,
            guest: roomState.guest
          },
          movieMeta: roomState.movieMeta,
          audioTracks: roomState.audioTracks,
          selectedAudioTrack: roomState.selectedAudioTrack,
          playbackState: syncedState,
          messages: roomState.messages.slice(-100)
        });

        // Broadcast updated participant presence to the room
        io.to(normalizedId).emit('participants-updated', {
          host: roomState.host,
          guest: roomState.guest
        });

        // Notify the other participant that peer joined / reconnected (triggers WebRTC handshake)
        socket.to(normalizedId).emit('peer-joined', {
          role: currentRole,
          user: participantInfo
        });
      } catch (err) {
        console.error('join-room error:', err);
        callback?.({ error: 'Failed to join room' });
      }
    });

    // Host publishes sanitized movie metadata (NO local file path)
    socket.on('movie-selected', async ({ roomId, movieMeta }) => {
      if (!currentRoomId || currentRole !== 'host') return;
      const roomState = activeRooms.get(currentRoomId);
      if (!roomState) return;

      const safeMeta = {
        title: String(movieMeta?.title || 'Untitled Movie').slice(0, 255),
        duration: Number(movieMeta?.duration || 0),
        size: Number(movieMeta?.size || 0),
        type: String(movieMeta?.type || 'video/mp4').slice(0, 100),
        thumbnail: movieMeta?.thumbnail || null
      };

      roomState.movieMeta = safeMeta;
      roomState.playbackState = {
        isPlaying: false,
        currentTime: 0,
        playbackRate: 1,
        updatedAt: Date.now()
      };

      await updateRoomInDB(currentRoomId, {
        movie_title: safeMeta.title,
        movie_duration: safeMeta.duration,
        movie_size: safeMeta.size,
        movie_type: safeMeta.type
      });

      io.to(currentRoomId).emit('movie-updated', safeMeta);
    });

    // Host publishes detected audio tracks for multi-audio files
    socket.on('audio-tracks-updated', ({ audioTracks, selectedAudioTrack }) => {
      if (!currentRoomId || currentRole !== 'host') return;
      const roomState = activeRooms.get(currentRoomId);
      if (!roomState) return;
      roomState.audioTracks = Array.isArray(audioTracks) ? audioTracks : [];
      roomState.selectedAudioTrack = Number(selectedAudioTrack || 0);
      io.to(currentRoomId).emit('audio-tracks-updated', {
        audioTracks: roomState.audioTracks,
        selectedAudioTrack: roomState.selectedAudioTrack
      });
    });

    // Audio language switch request (host switches FFmpeg audio stream at current timestamp)
    socket.on('change-audio-track', ({ trackIndex }) => {
      if (!currentRoomId) return;
      const roomState = activeRooms.get(currentRoomId);
      if (!roomState) return;
      roomState.selectedAudioTrack = Number(trackIndex || 0);
      io.to(currentRoomId).emit('change-audio-track', {
        trackIndex: roomState.selectedAudioTrack,
        senderRole: currentRole
      });
    });

    // WebRTC Signaling: SDP Offer, SDP Answer, ICE Candidates
    socket.on('webrtc-offer', ({ offer }) => {
      if (!currentRoomId) return;
      socket.to(currentRoomId).emit('webrtc-offer', { offer, fromRole: currentRole });
    });

    socket.on('webrtc-answer', ({ answer }) => {
      if (!currentRoomId) return;
      socket.to(currentRoomId).emit('webrtc-answer', { answer, fromRole: currentRole });
    });

    socket.on('webrtc-ice-candidate', ({ candidate }) => {
      if (!currentRoomId) return;
      socket.to(currentRoomId).emit('webrtc-ice-candidate', { candidate, fromRole: currentRole });
    });

    socket.on('request-stream', () => {
      if (!currentRoomId) return;
      socket.to(currentRoomId).emit('stream-requested', { fromRole: currentRole });
    });

    // Real-time Playback Synchronization (Play, Pause, Seek, Rate, Heartbeat)
    socket.on('sync-playback', ({ action, currentTime, playbackRate, isPlaying }) => {
      if (!currentRoomId) return;
      const roomState = activeRooms.get(currentRoomId);
      if (!roomState) return;

      roomState.playbackState = {
        isPlaying: typeof isPlaying === 'boolean' ? isPlaying : roomState.playbackState.isPlaying,
        currentTime: typeof currentTime === 'number' ? currentTime : roomState.playbackState.currentTime,
        playbackRate: typeof playbackRate === 'number' ? playbackRate : roomState.playbackState.playbackRate,
        updatedAt: Date.now()
      };

      socket.to(currentRoomId).emit('sync-playback', {
        action,
        ...roomState.playbackState,
        senderRole: currentRole,
        senderName: socket.user.username
      });
    });

    // Host periodic timestamp heartbeat so guest stays drift-free
    socket.on('sync-heartbeat', ({ currentTime, isPlaying, playbackRate }) => {
      if (!currentRoomId || currentRole !== 'host') return;
      const roomState = activeRooms.get(currentRoomId);
      if (!roomState) return;

      roomState.playbackState = {
        isPlaying,
        currentTime,
        playbackRate,
        updatedAt: Date.now()
      };

      socket.to(currentRoomId).emit('sync-heartbeat', roomState.playbackState);
    });

    // Buffering status synchronization
    socket.on('buffering-status', ({ buffering }) => {
      if (!currentRoomId) return;
      const roomState = activeRooms.get(currentRoomId);
      if (!roomState) return;

      if (currentRole === 'host' && roomState.host) {
        roomState.host.buffering = Boolean(buffering);
      } else if (currentRole === 'guest' && roomState.guest) {
        roomState.guest.buffering = Boolean(buffering);
      }

      io.to(currentRoomId).emit('participants-updated', {
        host: roomState.host,
        guest: roomState.guest
      });
    });

    // Real-time Chat with sender name, avatar, timestamp, emoji support
    socket.on('chat-message', async ({ message }) => {
      if (!currentRoomId || !message || !message.trim()) return;
      const roomState = activeRooms.get(currentRoomId);
      if (!roomState) return;

      const chatMsg = {
        id: uuidv4(),
        senderId: socket.user.id,
        senderName: socket.user.username,
        senderAvatar: socket.user.avatar_url,
        senderRole: currentRole,
        message: message.trim().slice(0, 1000),
        timestamp: new Date().toISOString()
      };

      roomState.messages.push(chatMsg);
      if (roomState.messages.length > 200) {
        roomState.messages.shift();
      }

      if (!isMemoryMode()) {
        try {
          const pool = getPool();
          await pool.query(
            'INSERT INTO chat_messages (id, room_id, sender_id, sender_name, message) VALUES (?, ?, ?, ?, ?)',
            [chatMsg.id, currentRoomId, chatMsg.senderId, chatMsg.senderName, chatMsg.message]
          );
        } catch (err) {
          console.error('Chat persist error:', err.message);
        }
      }

      io.to(currentRoomId).emit('chat-message', chatMsg);
    });

    // Live floating emoji reactions over the video player
    socket.on('video-reaction', ({ emoji }) => {
      if (!currentRoomId || !emoji) return;
      io.to(currentRoomId).emit('video-reaction', {
        id: uuidv4(),
        emoji: String(emoji).slice(0, 8),
        senderName: socket.user.username
      });
    });

    // Host closes room -> ends session for both participants
    socket.on('close-room', async () => {
      if (!currentRoomId || currentRole !== 'host') return;
      await updateRoomInDB(currentRoomId, { status: 'closed', closed_at: new Date() });
      cleanupRoomTranscode(currentRoomId);
      io.to(currentRoomId).emit('room-closed', { reason: 'The host ended the movie session.' });
      activeRooms.delete(currentRoomId);
    });

    // Handle disconnect (supports automatic reconnection without closing room)
    socket.on('disconnect', () => {
      if (!currentRoomId) return;
      const roomState = activeRooms.get(currentRoomId);
      if (!roomState) return;

      if (currentRole === 'host' && roomState.host?.socketId === socket.id) {
        roomState.host.connected = false;
        roomState.host.buffering = false;
      } else if (currentRole === 'guest' && roomState.guest?.socketId === socket.id) {
        roomState.guest.connected = false;
        roomState.guest.buffering = false;
      }

      io.to(currentRoomId).emit('participants-updated', {
        host: roomState.host,
        guest: roomState.guest
      });
      socket.to(currentRoomId).emit('peer-disconnected', { role: currentRole });
    });
  });
}

module.exports = { setupSocketIO };
