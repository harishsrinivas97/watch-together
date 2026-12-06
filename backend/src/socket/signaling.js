const { v4: uuidv4 } = require('uuid');
const { verifyToken } = require('../middleware/auth');
const { getPool, isMemoryMode, memoryStore } = require('../config/db');
const { cleanupRoomTranscode } = require('../routes/transcode');
const { setBridgeIO, updateBridgeSocket } = require('../utils/sourceBridge');
const { setActiveRoomsRef } = require('../routes/rooms');

// Active in-memory room state for real-time signaling, sync & presence
const activeRooms = new Map();
const hostCleanupTimers = new Map(); // roomId -> Timeout

function getOrInitActiveRoom(roomId) {
  if (!activeRooms.has(roomId)) {
    activeRooms.set(roomId, {
      host: null, // { socketId, userId, username, avatar_url, connected, buffering }
      guest: null,
      movieMeta: null, // { title, duration, size, type, thumbnail } — NO local file path!
      audioTracks: [],
      selectedAudioTrack: 0,
      subtitleTracks: [],
      p2pFileMeta: null, // { mediaId, fileName, fileSize, mimeType }
      transcodeState: null, // { streamUrl, startSec, audioIdx, copyHevc }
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

async function recordWatchSession({ roomId, userId, partnerName, movieTitle, durationWatched }) {
  if (!userId || !movieTitle || durationWatched < 5) return;
  const id = uuidv4();
  const cleanTitle = String(movieTitle).slice(0, 255);
  const cleanPartner = String(partnerName || 'Friend').slice(0, 50);
  const cleanDur = Math.max(0, Number(durationWatched || 0));

  if (isMemoryMode()) {
    memoryStore.sessions.push({
      id,
      room_id: roomId,
      user_id: userId,
      partner_name: cleanPartner,
      movie_title: cleanTitle,
      duration_watched: cleanDur,
      watched_at: new Date()
    });
    return;
  }

  try {
    const pool = getPool();
    await pool.query(
      'INSERT INTO watch_sessions (id, room_id, user_id, partner_name, movie_title, duration_watched) VALUES (?, ?, ?, ?, ?, ?)',
      [id, roomId, userId, cleanPartner, cleanTitle, cleanDur]
    );
  } catch (err) {
    console.error('Auto-record watch session error:', err.message);
  }
}

function setupSocketIO(io) {
  setBridgeIO(io);
  setActiveRoomsRef(activeRooms);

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
    socket.on('join-room', async ({ roomId, inviteToken, supportsP2PFile }, callback) => {
      try {
        const normalizedId = String(roomId || '').toUpperCase();
        const dbRoom = await fetchRoomFromDB(normalizedId);

        if (!dbRoom) {
          return callback?.({ error: 'Room not found' });
        }
        if (dbRoom.status === 'closed') {
          return callback?.({ error: 'This room has been closed by the host' });
        }

        const isHost = dbRoom.host_id === socket.user.id;
        const isExistingGuest = dbRoom.guest_id === socket.user.id;
        const hasValidToken = Boolean(inviteToken && inviteToken === dbRoom.invite_token);

        if (!isHost && !isExistingGuest && !hasValidToken) {
          return callback?.({ error: 'Invalid invitation link or unauthorized access' });
        }

        const roomState = getOrInitActiveRoom(normalizedId);

        // Enforce max 2 active participants; allow valid invite holder if no guest is currently connected
        if (!isHost) {
          if (roomState.guest && roomState.guest.connected && roomState.guest.userId !== socket.user.id) {
            return callback?.({ error: 'Room is full (only 2 participants allowed)' });
          }
          if (dbRoom.guest_id && dbRoom.guest_id !== socket.user.id && !hasValidToken) {
            return callback?.({ error: 'Room is locked to another friend' });
          }
        }

        // Disconnect stale tab socket if the same user rejoins from another tab
        const existingSlot = isHost ? roomState.host : roomState.guest;
        if (existingSlot?.connected && existingSlot.socketId && existingSlot.socketId !== socket.id) {
          const oldSock = io.sockets.sockets.get(existingSlot.socketId);
          if (oldSock) {
            oldSock.emit('session-replaced', { reason: 'You opened this room in another tab.' });
            oldSock.leave(normalizedId);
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
          buffering: false,
          supportsP2PFile: Boolean(supportsP2PFile)
        };

        if (isHost) {
          roomState.host = participantInfo;
          const pendingTimer = hostCleanupTimers.get(normalizedId);
          if (pendingTimer) {
            clearTimeout(pendingTimer);
            hostCleanupTimers.delete(normalizedId);
          }
          updateBridgeSocket(normalizedId, socket.user.id, socket.id);
        } else {
          roomState.guest = participantInfo;
          if (dbRoom.guest_id !== socket.user.id) {
            await updateRoomInDB(normalizedId, { guest_id: socket.user.id, status: 'active' });
          }
        }

        socket.join(normalizedId);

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
          socketId: socket.id,
          participants: {
            host: roomState.host,
            guest: roomState.guest
          },
          movieMeta: roomState.movieMeta,
          audioTracks: roomState.audioTracks,
          selectedAudioTrack: roomState.selectedAudioTrack,
          subtitleTracks: roomState.subtitleTracks,
          p2pFileMeta: roomState.p2pFileMeta,
          transcodeState: roomState.transcodeState,
          playbackState: syncedState,
          messages: roomState.messages.slice(-100)
        });

        io.to(normalizedId).emit('participants-updated', {
          host: roomState.host,
          guest: roomState.guest
        });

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
    socket.on('movie-selected', async ({ movieMeta }) => {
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
      roomState.audioTracks = [];
      roomState.subtitleTracks = [];
      roomState.selectedAudioTrack = 0;
      roomState.p2pFileMeta = null;
      roomState.transcodeState = null;
      roomState.playbackState = {
        isPlaying: false,
        currentTime: 0,
        playbackRate: 1,
        updatedAt: Date.now()
      };

      if (roomState.guest) roomState.guest.buffering = false;
      if (roomState.host) roomState.host.buffering = false;

      await updateRoomInDB(currentRoomId, {
        movie_title: safeMeta.title,
        movie_duration: safeMeta.duration,
        movie_size: safeMeta.size,
        movie_type: safeMeta.type
      });

      io.to(currentRoomId).emit('movie-updated', safeMeta);
      io.to(currentRoomId).emit('participants-updated', {
        host: roomState.host,
        guest: roomState.guest
      });
    });

    // Host publishes detected audio & embedded subtitle tracks
    socket.on('audio-tracks-updated', ({ audioTracks, selectedAudioTrack, subtitleTracks }) => {
      if (!currentRoomId || currentRole !== 'host') return;
      const roomState = activeRooms.get(currentRoomId);
      if (!roomState) return;

      roomState.audioTracks = Array.isArray(audioTracks) ? audioTracks : [];
      roomState.selectedAudioTrack = Number(selectedAudioTrack || 0);
      if (Array.isArray(subtitleTracks)) {
        roomState.subtitleTracks = subtitleTracks;
      }

      io.to(currentRoomId).emit('audio-tracks-updated', {
        audioTracks: roomState.audioTracks,
        selectedAudioTrack: roomState.selectedAudioTrack,
        subtitleTracks: roomState.subtitleTracks
      });
    });

    // Audio language switch request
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

    // Host announces P2P DataChannel file streaming readiness (zero re-encoding, exact A/V sync)
    socket.on('p2p-file-meta', (meta) => {
      if (!currentRoomId || currentRole !== 'host') return;
      const roomState = activeRooms.get(currentRoomId);
      if (!roomState) return;
      roomState.p2pFileMeta = meta || null;
      roomState.transcodeState = null;
      socket.to(currentRoomId).emit('p2p-file-meta', roomState.p2pFileMeta);
    });

    // Host announces shared server fMP4 stream state so guest connects directly to the same muxed FFmpeg stream
    socket.on('transcode-stream-sync', (state) => {
      if (!currentRoomId || currentRole !== 'host') return;
      const roomState = activeRooms.get(currentRoomId);
      if (!roomState) return;
      roomState.transcodeState = state || null;
      roomState.p2pFileMeta = null;
      socket.to(currentRoomId).emit('transcode-stream-sync', roomState.transcodeState);
    });

    socket.on('request-stream', ({ supportsP2PFile, fallbackReason } = {}) => {
      if (!currentRoomId) return;
      const roomState = activeRooms.get(currentRoomId);
      if (currentRole === 'guest' && roomState?.guest && typeof supportsP2PFile === 'boolean') {
        roomState.guest.supportsP2PFile = supportsP2PFile;
      }
      socket.to(currentRoomId).emit('stream-requested', {
        fromRole: currentRole,
        supportsP2PFile,
        fallbackReason
      });
    });

    // Automatic partner buffering recovery signaling
    socket.on('request-stream-recovery', ({ reason } = {}) => {
      if (!currentRoomId) return;
      socket.to(currentRoomId).emit('stream-recovery-requested', {
        fromRole: currentRole,
        reason: String(reason || 'buffering')
      });
    });

    socket.on('request-quality-stepdown', () => {
      if (!currentRoomId) return;
      socket.to(currentRoomId).emit('quality-stepdown-requested', {
        fromRole: currentRole
      });
    });

    // Real-time Playback Synchronization (Play, Pause, Seek, Rate)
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

      // When paused, clear transient buffering badges so overlay doesn't stay stuck
      if (roomState.playbackState.isPlaying === false) {
        if (roomState.host) roomState.host.buffering = false;
        if (roomState.guest) roomState.guest.buffering = false;
        io.to(currentRoomId).emit('participants-updated', {
          host: roomState.host,
          guest: roomState.guest
        });
      }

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
        isPlaying: Boolean(isPlaying),
        currentTime: Number(currentTime || 0),
        playbackRate: Number(playbackRate || 1),
        updatedAt: Date.now()
      };

      socket.to(currentRoomId).emit('sync-heartbeat', roomState.playbackState);
    });

    // Guest periodic timestamp heartbeat so host sees friend's live position and drift
    socket.on('guest-heartbeat', ({ currentTime, isPlaying }) => {
      if (!currentRoomId || currentRole !== 'guest') return;
      const roomState = activeRooms.get(currentRoomId);
      if (!roomState) return;

      roomState.guestPlayback = {
        isPlaying: Boolean(isPlaying),
        currentTime: Number(currentTime || 0),
        updatedAt: Date.now()
      };

      socket.to(currentRoomId).emit('guest-heartbeat', roomState.guestPlayback);
    });

    // Bidirectional Sync Button signaling (Friend -> Host, Host -> Friend, or Pull Friend)
    socket.on('request-sync', ({ mode = 'sync-to-partner', currentTime, isPlaying, playbackRate } = {}) => {
      if (!currentRoomId) return;
      if (mode === 'pull-partner') {
        socket.to(currentRoomId).emit('force-sync-to-peer', {
          currentTime: Number(currentTime || 0),
          isPlaying: Boolean(isPlaying),
          playbackRate: Number(playbackRate || 1),
          senderRole: currentRole,
          senderName: socket.user.username
        });
      } else {
        socket.to(currentRoomId).emit('sync-requested', {
          requesterRole: currentRole,
          requesterName: socket.user.username
        });
      }
    });

    socket.on('sync-now-state', ({ currentTime, isPlaying, playbackRate, transcodeState, p2pFileMeta }) => {
      if (!currentRoomId) return;
      const roomState = activeRooms.get(currentRoomId);
      if (!roomState) return;

      const payload = {
        currentTime: Number(currentTime || 0),
        isPlaying: Boolean(isPlaying),
        playbackRate: Number(playbackRate || 1),
        transcodeState: transcodeState || null,
        p2pFileMeta: p2pFileMeta || null,
        senderRole: currentRole,
        senderName: socket.user.username
      };

      if (currentRole === 'host') {
        roomState.playbackState = {
          isPlaying: payload.isPlaying,
          currentTime: payload.currentTime,
          playbackRate: payload.playbackRate,
          updatedAt: Date.now()
        };
      }

      socket.to(currentRoomId).emit('sync-now-state', payload);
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

    // Real-time Chat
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

    socket.on('chat-typing', ({ typing }) => {
      if (!currentRoomId) return;
      socket.to(currentRoomId).emit('chat-typing', {
        username: socket.user.username,
        typing: Boolean(typing)
      });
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

    // Host rotates invite / kicks current guest cleanly
    socket.on('invite-reset', () => {
      if (!currentRoomId || currentRole !== 'host') return;
      const roomState = activeRooms.get(currentRoomId);
      if (!roomState) return;
      if (roomState.guest?.socketId) {
        const guestSock = io.sockets.sockets.get(roomState.guest.socketId);
        if (guestSock) {
          guestSock.emit('room-closed', { reason: 'The host reset the room invite link.' });
          guestSock.leave(currentRoomId);
        }
      }
      roomState.guest = null;
      io.to(currentRoomId).emit('participants-updated', {
        host: roomState.host,
        guest: null
      });
    });

    // Host closes room -> persists session history for both users and cleans up bridge/ffmpeg
    socket.on('close-room', async () => {
      if (!currentRoomId || currentRole !== 'host') return;
      const roomState = activeRooms.get(currentRoomId);

      if (roomState?.movieMeta) {
        const elapsed = roomState.playbackState.isPlaying
          ? ((Date.now() - roomState.playbackState.updatedAt) / 1000) * roomState.playbackState.playbackRate
          : 0;
        const durationWatched = Math.max(0, roomState.playbackState.currentTime + elapsed);

        if (roomState.guest?.userId) {
          await recordWatchSession({
            roomId: currentRoomId,
            userId: roomState.guest.userId,
            partnerName: roomState.host?.username || 'Host',
            movieTitle: roomState.movieMeta.title,
            durationWatched
          });
        }
      }

      const pendingTimer = hostCleanupTimers.get(currentRoomId);
      if (pendingTimer) {
        clearTimeout(pendingTimer);
        hostCleanupTimers.delete(currentRoomId);
      }

      await updateRoomInDB(currentRoomId, { status: 'closed', closed_at: new Date() });
      cleanupRoomTranscode(currentRoomId);
      io.to(currentRoomId).emit('room-closed', { reason: 'The host ended the movie session.' });
      activeRooms.delete(currentRoomId);
    });

    // Handle disconnect (graceful reconnection window before cleaning up bridge/transcode)
    socket.on('disconnect', () => {
      if (!currentRoomId) return;
      const roomId = currentRoomId;
      const role = currentRole;
      const roomState = activeRooms.get(roomId);
      if (!roomState) return;

      if (role === 'host' && roomState.host?.socketId === socket.id) {
        roomState.host.connected = false;
        roomState.host.buffering = false;

        // If host doesn't return within 90 seconds, release FFmpeg & bridge memory
        const existingTimer = hostCleanupTimers.get(roomId);
        if (existingTimer) clearTimeout(existingTimer);
        const timer = setTimeout(() => {
          const latest = activeRooms.get(roomId);
          if (!latest || !latest.host?.connected) {
            cleanupRoomTranscode(roomId);
          }
          hostCleanupTimers.delete(roomId);
        }, 90000);
        hostCleanupTimers.set(roomId, timer);
      } else if (role === 'guest' && roomState.guest?.socketId === socket.id) {
        roomState.guest.connected = false;
        roomState.guest.buffering = false;
      }

      io.to(roomId).emit('participants-updated', {
        host: roomState.host,
        guest: roomState.guest
      });
      socket.to(roomId).emit('peer-disconnected', { role });
    });
  });
}

module.exports = { setupSocketIO };
