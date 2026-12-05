import { useState, useEffect, useRef, useCallback } from 'react';
import { io } from 'socket.io-client';
import {
  Copy,
  Check,
  Upload,
  Wifi,
  WifiOff,
  Radio,
  Power,
  LogOut,
  Users,
  Film,
  HardDrive,
  Clock,
  Activity,
  RefreshCw,
  ShieldAlert,
  PauseCircle
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { api, getSocketUrl, resolveApiUrl, resolveAssetUrl, getApiErrorMessage, formatBytes, formatTime } from '../utils/api';
import {
  FALLBACK_RTC_CONFIG,
  QUALITY_TIERS,
  TIER_ORDER,
  fetchRtcConfig,
  supportsNativeHevc,
  captureVideoStream,
  extractVideoMetadata
} from '../utils/webrtc';
import { createSourceBridgeClient } from '../utils/sourceBridge';
import VideoPlayer from '../components/VideoPlayer';
import ChatPanel from '../components/ChatPanel';
import Navbar from '../components/Navbar';

export default function MovieRoomPage({ roomId, inviteToken, onExitRoom }) {
  const { user } = useAuth();

  // Room & participant state
  const [roomInfo, setRoomInfo] = useState(null);
  const [role, setRole] = useState(null); // 'host' | 'guest'
  const [participants, setParticipants] = useState({ host: null, guest: null });
  const [movieMeta, setMovieMeta] = useState(null);
  const [messages, setMessages] = useState([]);
  const [typingUser, setTypingUser] = useState('');
  const [roomError, setRoomError] = useState('');
  const [copied, setCopied] = useState(false);
  const [theaterMode, setTheaterMode] = useState(false);

  // Playback & sync state
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [pausedForPartner, setPausedForPartner] = useState(false);
  const [autoPauseOnBuffer, setAutoPauseOnBuffer] = useState(true);
  const [videoError, setVideoError] = useState('');
  const [transcodeStatus, setTranscodeStatus] = useState(null); // null or descriptive message
  const [transcodeBaseUrl, setTranscodeBaseUrl] = useState(null);
  const [audioTracks, setAudioTracks] = useState([]);
  const [selectedAudioTrack, setSelectedAudioTrack] = useState(0);
  const [audioError, setAudioError] = useState('');
  const [subtitleTracks, setSubtitleTracks] = useState([]);
  const [selectedSubtitleTrack, setSelectedSubtitleTrack] = useState(null);
  const [subtitleUrl, setSubtitleUrl] = useState(null);
  const [subtitleLoading, setSubtitleLoading] = useState(false);
  const [toastMsg, setToastMsg] = useState('');

  // Network & WebRTC state
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  const [socketConnected, setSocketConnected] = useState(false);
  const [streamStatus, setStreamStatus] = useState('idle'); // 'idle' | 'connecting' | 'streaming' | 'disconnected'
  const [streamStats, setStreamStats] = useState(null);
  const [streamQuality, setStreamQuality] = useState('auto'); // 'auto' | 'high' | 'medium' | 'low' | 'saver'
  const [activeTier, setActiveTier] = useState('medium');
  const [reactions, setReactions] = useState([]);

  // Refs for fresh access inside Socket.IO / async callbacks
  const videoRef = useRef(null);
  const socketRef = useRef(null);
  const pcRef = useRef(null);
  const rtcConfigRef = useRef(FALLBACK_RTC_CONFIG);
  const iceQueueRef = useRef([]);
  const userMutedRef = useRef(false);
  const guestAutoplayMutedRef = useRef(false);
  const bridgeClientRef = useRef(null);
  const localObjectUrlRef = useRef(null);
  const subtitleObjectUrlRef = useRef(null);
  const selectedFileRef = useRef(null);
  const transcodeOffsetRef = useRef(0);
  const transcodeBaseUrlRef = useRef(null);
  const streamBaseUrlRef = useRef(null);
  const allowHevcCopyRef = useRef(false);
  const hevcRetriedRef = useRef(false);
  const transcodeFallbackActiveRef = useRef(false);
  const selectedAudioTrackRef = useRef(0);
  const toastTimerRef = useRef(null);
  const typingClearTimerRef = useRef(null);
  const roleRef = useRef(null);
  const participantsRef = useRef({ host: null, guest: null });
  const movieMetaRef = useRef(null);
  const movieSelectedRef = useRef(false);
  const isPlayingRef = useRef(false);
  const isBufferingRef = useRef(false);
  const autoPauseOnBufferRef = useRef(true);
  const pausedForPeerBufferRef = useRef(false);
  const peerBufferPauseTimerRef = useRef(null);
  const localBufferDebounceRef = useRef(null);
  const stuckBufferRecoveryTimerRef = useRef(null);
  const lastRecoveryEmitRef = useRef(0);
  const isOfferingRef = useRef(false);
  const streamQualityRef = useRef('auto');
  const activeTierRef = useRef('medium');
  const lastQualityAdjustRef = useRef(0);
  const lastPeerBufferTimestampsRef = useRef([]);
  const hasSavedSessionRef = useRef(false);
  const currentTimeRef = useRef(0);
  const startTranscodeStreamRef = useRef(null);
  const canPlayHandlerRef = useRef(null);

  useEffect(() => {
    participantsRef.current = participants;
  }, [participants]);

  useEffect(() => {
    movieMetaRef.current = movieMeta;
  }, [movieMeta]);

  useEffect(() => {
    isPlayingRef.current = isPlaying;
  }, [isPlaying]);

  useEffect(() => {
    autoPauseOnBufferRef.current = autoPauseOnBuffer;
  }, [autoPauseOnBuffer]);

  useEffect(() => {
    streamQualityRef.current = streamQuality;
  }, [streamQuality]);

  useEffect(() => {
    currentTimeRef.current = currentTime;
  }, [currentTime]);

  const showToast = useCallback((msg) => {
    setToastMsg(msg);
    clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastMsg(''), 3200);
  }, []);

  // Browser online/offline status
  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // Apply WebRTC encoding bitrate + resolution scaling to video senders
  const applyWebRTCQualityTier = useCallback(async (tierKey) => {
    const preset = QUALITY_TIERS[tierKey] || QUALITY_TIERS.medium;
    activeTierRef.current = tierKey;
    setActiveTier(tierKey);

    const pc = pcRef.current;
    if (!pc || roleRef.current !== 'host') return;

    for (const sender of pc.getSenders()) {
      if (sender.track?.kind === 'video') {
        try {
          const params = sender.getParameters();
          if (!params.encodings || params.encodings.length === 0) {
            params.encodings = [{}];
          }
          params.encodings[0].maxBitrate = preset.maxBitrate;
          params.encodings[0].scaleResolutionDownBy = preset.scaleDown;
          params.degradationPreference = 'maintain-framerate';
          await sender.setParameters(params);
        } catch {
          // Ignore unsupported browser constraints
        }
      }
    }
  }, []);

  const stepDownQualityTier = useCallback(
    (reasonToast) => {
      const now = Date.now();
      if (now - lastQualityAdjustRef.current < 8000) return false;
      const curIdx = TIER_ORDER.indexOf(activeTierRef.current);
      if (curIdx === -1 || curIdx >= TIER_ORDER.length - 1) return false;
      const nextTier = TIER_ORDER[curIdx + 1];
      lastQualityAdjustRef.current = now;
      applyWebRTCQualityTier(nextTier);
      if (reasonToast) showToast(reasonToast(QUALITY_TIERS[nextTier].label));
      return true;
    },
    [applyWebRTCQualityTier, showToast]
  );

  // Flush queued ICE candidates once remoteDescription is ready
  const flushIceQueue = useCallback(async (pc) => {
    while (iceQueueRef.current.length > 0) {
      const candidate = iceQueueRef.current.shift();
      try {
        await pc.addIceCandidate(new RTCIceCandidate(candidate));
      } catch (err) {
        console.warn('Queued ICE candidate error:', err.message);
      }
    }
  }, []);

  // Create or reset RTCPeerConnection
  const createPeerConnection = useCallback(
    (socket) => {
      if (pcRef.current) {
        pcRef.current.onicecandidate = null;
        pcRef.current.onconnectionstatechange = null;
        pcRef.current.ontrack = null;
        pcRef.current.close();
        pcRef.current = null;
      }
      iceQueueRef.current = [];

      const pc = new RTCPeerConnection(rtcConfigRef.current || FALLBACK_RTC_CONFIG);

      pc.onicecandidate = (event) => {
        if (event.candidate && socket.connected) {
          socket.emit('webrtc-ice-candidate', { candidate: event.candidate });
        }
      };

      pc.onconnectionstatechange = () => {
        const state = pc.connectionState;
        if (state === 'connected') {
          setStreamStatus('streaming');
          if (roleRef.current === 'host') {
            const targetTier = streamQualityRef.current === 'auto' ? activeTierRef.current : streamQualityRef.current;
            applyWebRTCQualityTier(targetTier);
          }
        } else if (state === 'connecting') {
          setStreamStatus('connecting');
        } else if (state === 'failed') {
          setStreamStatus('disconnected');
          if (roleRef.current === 'host' && typeof pc.restartIce === 'function') {
            pc.restartIce();
          } else if (roleRef.current === 'guest') {
            socket.emit('request-stream-recovery', { reason: 'ice-failed' });
          }
        } else if (state === 'disconnected' || state === 'closed') {
          setStreamStatus('disconnected');
        }
      };

      // Guest receives live MediaStream from Host
      pc.ontrack = (event) => {
        if (roleRef.current === 'guest' && videoRef.current) {
          // Keep audio and video playout buffers aligned on mobile/desktop receivers
          if (event.receiver && 'playoutDelayHint' in event.receiver) {
            try {
              event.receiver.playoutDelayHint = 0.15;
            } catch {
              // Ignore if unsupported
            }
          }

          const remoteStream = event.streams?.[0] || new MediaStream([event.track]);
          const video = videoRef.current;
          if (video.srcObject !== remoteStream) {
            video.srcObject = remoteStream;
          }
          setStreamStatus('streaming');

          // Always keep MediaStream decoder running on Guest so video never lags behind audio after pause/resume
          const shouldMute = !isPlayingRef.current || userMutedRef.current;
          video.muted = shouldMute;
          video.play().catch(() => {
            video.muted = true;
            guestAutoplayMutedRef.current = true;
            setMuted(true);
            video.play().catch(() => {});
          });
        }
      };

      pcRef.current = pc;
      return pc;
    },
    [applyWebRTCQualityTier]
  );

  // Host starts or renegotiates WebRTC MediaStream offer
  const startHostWebRTCStream = useCallback(
    async (socket, { forceRenegotiate = false } = {}) => {
      if (roleRef.current !== 'host' || !videoRef.current || !movieSelectedRef.current || !socket?.connected) return;
      if (videoRef.current.readyState < 2 && videoRef.current.videoWidth === 0) return;
      if (isOfferingRef.current && !forceRenegotiate) return;

      try {
        isOfferingRef.current = true;
        const stream = captureVideoStream(videoRef.current);
        if (!stream || stream.getTracks().length === 0) {
          isOfferingRef.current = false;
          return;
        }

        // Skip redundant work if PC is already connected with the exact same tracks
        const existingPc = pcRef.current;
        if (!forceRenegotiate && existingPc && existingPc.connectionState === 'connected') {
          const senders = existingPc.getSenders();
          const newVideoTrack = stream.getVideoTracks()[0];
          const newAudioTrack = stream.getAudioTracks()[0];
          const videoSender = senders.find((s) => s.track?.kind === 'video');
          const audioSender = senders.find((s) => s.track?.kind === 'audio');

          if (
            (!newVideoTrack || videoSender?.track === newVideoTrack) &&
            (!newAudioTrack || audioSender?.track === newAudioTrack)
          ) {
            isOfferingRef.current = false;
            return;
          }
        }

        setStreamStatus('connecting');
        const pc = createPeerConnection(socket);
        const tierKey = streamQualityRef.current === 'auto' ? activeTierRef.current : streamQualityRef.current;
        const preset = QUALITY_TIERS[tierKey] || QUALITY_TIERS.medium;

        stream.getTracks().forEach((track) => {
          const sender = pc.addTrack(track, stream);
          if (track.kind === 'video') {
            try {
              const params = sender.getParameters();
              if (!params.encodings || params.encodings.length === 0) params.encodings = [{}];
              params.encodings[0].maxBitrate = preset.maxBitrate;
              params.encodings[0].scaleResolutionDownBy = preset.scaleDown;
              params.degradationPreference = 'maintain-framerate';
              sender.setParameters(params).catch(() => {});
            } catch {
              // Ignore pre-negotiation restriction
            }
          }
        });

        // Prefer H.264 / VP9 for cleaner movie quality
        if (typeof RTCRtpReceiver !== 'undefined' && RTCRtpReceiver.getCapabilities) {
          const caps = RTCRtpReceiver.getCapabilities('video')?.codecs || [];
          const preferred = [
            ...caps.filter((c) => c.mimeType.toLowerCase() === 'video/h264'),
            ...caps.filter((c) => c.mimeType.toLowerCase() === 'video/vp9'),
            ...caps.filter((c) => !['video/h264', 'video/vp9'].includes(c.mimeType.toLowerCase()))
          ];
          pc.getTransceivers().forEach((t) => {
            if (t.sender.track?.kind === 'video' && typeof t.setCodecPreferences === 'function') {
              try {
                t.setCodecPreferences(preferred);
              } catch {
                // Ignore if unsupported
              }
            }
          });
        }

        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        socket.emit('webrtc-offer', { offer: pc.localDescription });
      } catch (err) {
        console.error('WebRTC host offer error:', err);
        setStreamStatus('disconnected');
      } finally {
        setTimeout(() => {
          isOfferingRef.current = false;
        }, 700);
      }
    },
    [createPeerConnection]
  );

  // Guest smooth timeline interpolation between 2-second host heartbeats
  useEffect(() => {
    if (role !== 'guest' || !isPlaying || isBuffering || pausedForPartner) return;
    const timer = setInterval(() => {
      setCurrentTime((prev) => prev + 0.25 * playbackRate);
    }, 250);
    return () => clearInterval(timer);
  }, [role, isPlaying, isBuffering, pausedForPartner, playbackRate]);

  // Debounced buffering status reporter + Guest stuck-buffer auto-recovery
  const handleBufferingChange = useCallback((buffering) => {
    const socket = socketRef.current;

    if (!buffering || !isPlayingRef.current || !movieMetaRef.current) {
      clearTimeout(localBufferDebounceRef.current);
      clearTimeout(stuckBufferRecoveryTimerRef.current);
      if (isBufferingRef.current) {
        isBufferingRef.current = false;
        setIsBuffering(false);
        socket?.emit('buffering-status', { buffering: false });
      }
      return;
    }

    if (isBufferingRef.current) return;

    clearTimeout(localBufferDebounceRef.current);
    localBufferDebounceRef.current = setTimeout(() => {
      if (!isPlayingRef.current) return;
      isBufferingRef.current = true;
      setIsBuffering(true);
      socket?.emit('buffering-status', { buffering: true });

      // If Guest stays stuck buffering for > 4.5s, trigger automatic recovery & bitrate stepdown
      if (roleRef.current === 'guest') {
        clearTimeout(stuckBufferRecoveryTimerRef.current);
        stuckBufferRecoveryTimerRef.current = setTimeout(() => {
          const now = Date.now();
          if (isBufferingRef.current && isPlayingRef.current && now - lastRecoveryEmitRef.current > 10000) {
            lastRecoveryEmitRef.current = now;
            socket?.emit('request-quality-stepdown');
            socket?.emit('request-stream-recovery', { reason: 'guest-stuck-buffer' });
            showToast('Optimizing stream quality for smoother playback...');
          }
        }, 4500);
      }
    }, 850);
  }, [showToast]);

  // Host: Automatically pause & wait if Partner buffers > 1.2s, and resume when Partner recovers
  useEffect(() => {
    if (role !== 'host') return;
    const guestBuffering = Boolean(participants.guest?.buffering && participants.guest?.connected);

    if (guestBuffering && autoPauseOnBuffer && isPlayingRef.current && !pausedForPeerBufferRef.current) {
      clearTimeout(peerBufferPauseTimerRef.current);
      peerBufferPauseTimerRef.current = setTimeout(() => {
        if (!participantsRef.current.guest?.buffering || !isPlayingRef.current) return;
        const video = videoRef.current;
        if (!video) return;

        pausedForPeerBufferRef.current = true;
        setPausedForPartner(true);
        video.pause();
        setIsPlaying(false);

        const liveTime = transcodeOffsetRef.current + video.currentTime;
        socketRef.current?.emit('sync-playback', {
          action: 'buffer-wait',
          isPlaying: false,
          currentTime: liveTime,
          playbackRate: video.playbackRate
        });
        showToast('Paused briefly while partner catches up...');
      }, 1200);
    } else if (!guestBuffering) {
      clearTimeout(peerBufferPauseTimerRef.current);
      if (pausedForPeerBufferRef.current) {
        pausedForPeerBufferRef.current = false;
        setPausedForPartner(false);
        const video = videoRef.current;
        if (video) {
          video.play().catch(() => {});
          setIsPlaying(true);
          const liveTime = transcodeOffsetRef.current + video.currentTime;
          socketRef.current?.emit('sync-playback', {
            action: 'buffer-resume',
            isPlaying: true,
            currentTime: liveTime,
            playbackRate: video.playbackRate
          });
          showToast('Partner ready — resuming playback!');
        }
      }
    }

    return () => clearTimeout(peerBufferPauseTimerRef.current);
  }, [role, participants.guest?.buffering, participants.guest?.connected, autoPauseOnBuffer, showToast]);

  // Validate room, fetch ICE config, and connect Socket.IO signaling
  useEffect(() => {
    let active = true;
    bridgeClientRef.current = createSourceBridgeClient({
      roomId,
      getFile: () => selectedFileRef.current
    });

    async function initRoom() {
      try {
        const [roomRes, rtcCfg] = await Promise.all([
          api.get(`/rooms/${roomId}`, { params: inviteToken ? { token: inviteToken } : {} }),
          fetchRtcConfig(api)
        ]);
        if (!active) return;
        rtcConfigRef.current = rtcCfg;
        setRoomInfo(roomRes.data.room);

        const token = localStorage.getItem('wt_token');
        const socket = io(getSocketUrl(), {
          auth: { token },
          reconnection: true,
          reconnectionAttempts: Infinity,
          reconnectionDelay: 1000
        });
        socketRef.current = socket;

        socket.on('connect', () => {
          setSocketConnected(true);
          socket.emit('join-room', { roomId, inviteToken }, (resp) => {
            if (!active) return;
            if (resp?.error) {
              setRoomError(resp.error);
              return;
            }
            roleRef.current = resp.role;
            setRole(resp.role);
            setParticipants(resp.participants);
            setMessages(resp.messages || []);

            if (resp.movieMeta) {
              setMovieMeta(resp.movieMeta);
              setDuration(resp.movieMeta.duration || 0);
            }
            if (Array.isArray(resp.audioTracks)) {
              setAudioTracks(resp.audioTracks);
            }
            if (Array.isArray(resp.subtitleTracks)) {
              setSubtitleTracks(resp.subtitleTracks);
            }
            if (typeof resp.selectedAudioTrack === 'number') {
              setSelectedAudioTrack(resp.selectedAudioTrack);
              selectedAudioTrackRef.current = resp.selectedAudioTrack;
            }
            if (resp.playbackState) {
              setIsPlaying(resp.playbackState.isPlaying);
              setCurrentTime(resp.playbackState.currentTime || 0);
              setPlaybackRate(resp.playbackState.playbackRate || 1);
            }

            if (resp.role === 'guest' && resp.movieMeta) {
              socket.emit('request-stream');
            }
            if (resp.role === 'host' && movieSelectedRef.current && resp.participants?.guest?.connected) {
              startHostWebRTCStream(socket, { forceRenegotiate: true });
            }
          });
        });

        socket.on('disconnect', () => {
          setSocketConnected(false);
        });

        socket.on('bridge-pull', (payload) => {
          bridgeClientRef.current?.handlePull(payload);
        });

        socket.on('participants-updated', (data) => {
          setParticipants(data);
        });

        socket.on('peer-joined', ({ role: joinedRole, user: joinedUser }) => {
          showToast(`${joinedUser?.username || 'Your friend'} joined the room`);
          if (joinedRole === 'guest' && roleRef.current === 'host' && movieSelectedRef.current) {
            startHostWebRTCStream(socket, { forceRenegotiate: true });
          }
        });

        socket.on('peer-disconnected', ({ role: leftRole }) => {
          if (leftRole === 'guest') {
            setStreamStatus('idle');
            pausedForPeerBufferRef.current = false;
            setPausedForPartner(false);
          }
        });

        socket.on('stream-requested', () => {
          if (roleRef.current === 'host' && movieSelectedRef.current) {
            startHostWebRTCStream(socket, { forceRenegotiate: true });
          }
        });

        socket.on('quality-stepdown-requested', () => {
          if (roleRef.current === 'host' && streamQualityRef.current === 'auto') {
            lastPeerBufferTimestampsRef.current.push(Date.now());
            stepDownQualityTier((label) => `Adjusted quality to ${label} for partner`);
          }
        });

        socket.on('stream-recovery-requested', () => {
          if (roleRef.current === 'host' && movieSelectedRef.current) {
            startHostWebRTCStream(socket, { forceRenegotiate: true });
          }
        });

        socket.on('movie-updated', (meta) => {
          setMovieMeta(meta);
          setDuration(meta.duration || 0);
          setCurrentTime(0);
          setIsPlaying(false);
          setIsBuffering(false);
          isBufferingRef.current = false;
        });

        socket.on('audio-tracks-updated', ({ audioTracks: tracks, selectedAudioTrack: activeIdx, subtitleTracks: subs }) => {
          setAudioTracks(tracks || []);
          setSelectedAudioTrack(Number(activeIdx || 0));
          selectedAudioTrackRef.current = Number(activeIdx || 0);
          if (Array.isArray(subs)) {
            setSubtitleTracks(subs);
          }
        });

        socket.on('change-audio-track', ({ trackIndex, senderRole }) => {
          const idx = Number(trackIndex || 0);
          setSelectedAudioTrack(idx);
          selectedAudioTrackRef.current = idx;
          if (senderRole === 'guest' && roleRef.current === 'host' && streamBaseUrlRef.current && videoRef.current) {
            const video = videoRef.current;
            const resumeSec = Math.max(0, Math.floor(transcodeOffsetRef.current + video.currentTime));
            const wasPlaying = !video.paused;
            startTranscodeStreamRef.current?.(resumeSec, idx, wasPlaying);
          }
        });

        // WebRTC Signaling handlers with ICE queue
        socket.on('webrtc-offer', async ({ offer }) => {
          if (roleRef.current !== 'guest') return;
          try {
            setStreamStatus('connecting');
            const pc = createPeerConnection(socket);
            await pc.setRemoteDescription(new RTCSessionDescription(offer));
            await flushIceQueue(pc);
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            socket.emit('webrtc-answer', { answer });
          } catch (err) {
            console.error('Error handling WebRTC offer:', err);
          }
        });

        socket.on('webrtc-answer', async ({ answer }) => {
          if (roleRef.current !== 'host' || !pcRef.current) return;
          try {
            await pcRef.current.setRemoteDescription(new RTCSessionDescription(answer));
            await flushIceQueue(pcRef.current);
          } catch (err) {
            console.error('Error handling WebRTC answer:', err);
          }
        });

        socket.on('webrtc-ice-candidate', async ({ candidate }) => {
          if (!candidate) return;
          const pc = pcRef.current;
          if (!pc || !pc.remoteDescription) {
            iceQueueRef.current.push(candidate);
            return;
          }
          try {
            await pc.addIceCandidate(new RTCIceCandidate(candidate));
          } catch (err) {
            console.warn('ICE candidate error:', err.message);
          }
        });

        // Real-time Playback Sync
        socket.on('sync-playback', async ({ action, isPlaying: nextPlaying, currentTime: nextTime, playbackRate: nextRate, senderName }) => {
          const video = videoRef.current;
          if (!video) return;

          if (action && senderName) {
            if (action === 'seek') showToast(`${senderName} jumped to ${formatTime(nextTime)}`);
            else if (action === 'rate') showToast(`${senderName} set speed to ${nextRate}x`);
          }

          if (typeof nextRate === 'number') {
            setPlaybackRate(nextRate);
            if (roleRef.current === 'host' && video.playbackRate !== nextRate) {
              video.playbackRate = nextRate;
            }
          }

          if (typeof nextTime === 'number' && roleRef.current === 'host') {
            const liveHostTime = transcodeOffsetRef.current + video.currentTime;
            if (Math.abs(liveHostTime - nextTime) > 0.9) {
              if (transcodeBaseUrlRef.current) {
                startTranscodeStreamRef.current?.(Math.max(0, Math.floor(nextTime)), selectedAudioTrackRef.current, Boolean(nextPlaying));
                setCurrentTime(nextTime);
                return;
              }
              video.currentTime = nextTime;
            }
          }
          if (typeof nextTime === 'number') {
            setCurrentTime(nextTime);
          }

          if (nextPlaying) {
            pausedForPeerBufferRef.current = false;
            setPausedForPartner(false);
            setIsPlaying(true);
            if (roleRef.current === 'guest') {
              video.muted = userMutedRef.current || guestAutoplayMutedRef.current;
              if (video.paused && video.srcObject) {
                video.play().catch(() => {
                  video.muted = true;
                  guestAutoplayMutedRef.current = true;
                  setMuted(true);
                  video.play().catch(() => {});
                });
              }
            } else {
              try {
                await video.play();
              } catch {
                video.muted = true;
                setMuted(true);
                await video.play().catch(() => {});
              }
            }
          } else {
            setIsPlaying(false);
            if (roleRef.current === 'guest') {
              // Keep Guest MediaStream video decoder alive & muted when paused to avoid mobile A/V desync
              video.muted = true;
            } else {
              video.pause();
            }
            if (isBufferingRef.current) {
              isBufferingRef.current = false;
              setIsBuffering(false);
            }
          }
        });

        // Periodic heartbeat from host keeps guest UI timestamp & state locked
        socket.on('sync-heartbeat', ({ currentTime: hostTime, isPlaying: hostPlaying, playbackRate: hostRate }) => {
          if (roleRef.current === 'guest') {
            setCurrentTime(hostTime);
            setIsPlaying(hostPlaying);
            setPlaybackRate(hostRate);
            if (videoRef.current && videoRef.current.srcObject) {
              videoRef.current.muted = !hostPlaying || userMutedRef.current || guestAutoplayMutedRef.current;
              if (videoRef.current.paused) {
                videoRef.current.play().catch(() => {});
              }
            }
          }
        });

        socket.on('chat-message', (msg) => {
          setMessages((prev) => [...prev, msg]);
        });

        socket.on('chat-typing', ({ username: typer, typing }) => {
          clearTimeout(typingClearTimerRef.current);
          if (typing) {
            setTypingUser(typer || 'Friend');
            typingClearTimerRef.current = setTimeout(() => setTypingUser(''), 2500);
          } else {
            setTypingUser('');
          }
        });

        socket.on('video-reaction', (reaction) => {
          const item = { ...reaction, left: 15 + Math.floor(Math.random() * 70) };
          setReactions((prev) => [...prev.slice(-12), item]);
          setTimeout(() => {
            setReactions((prev) => prev.filter((r) => r.id !== item.id));
          }, 2600);
        });

        socket.on('session-replaced', ({ reason }) => {
          setRoomError(reason || 'Session opened in another window.');
        });

        socket.on('room-closed', ({ reason }) => {
          setRoomError(reason || 'The room has been closed.');
        });
      } catch (err) {
        if (!active) return;
        setRoomError(getApiErrorMessage(err, 'Unable to join room'));
      }
    }

    initRoom();

    return () => {
      active = false;
      clearTimeout(toastTimerRef.current);
      clearTimeout(localBufferDebounceRef.current);
      clearTimeout(stuckBufferRecoveryTimerRef.current);
      clearTimeout(peerBufferPauseTimerRef.current);
      clearTimeout(typingClearTimerRef.current);
      bridgeClientRef.current?.abortAll();
      if (localObjectUrlRef.current) URL.revokeObjectURL(localObjectUrlRef.current);
      if (subtitleObjectUrlRef.current) URL.revokeObjectURL(subtitleObjectUrlRef.current);
      if (pcRef.current) pcRef.current.close();
      if (socketRef.current) socketRef.current.disconnect();
    };
  }, [roomId, inviteToken, createPeerConnection, flushIceQueue, startHostWebRTCStream, stepDownQualityTier, showToast]);

  // Live WebRTC Telemetry & Automatic Adaptive Bitrate (ABR)
  useEffect(() => {
    if (streamStatus !== 'streaming' || !pcRef.current) {
      setStreamStats(null);
      return;
    }

    let lastBytes = 0;
    let lastPacketsSent = 0;
    let lastPacketsLost = 0;
    let lastTime = Date.now();

    const timer = setInterval(async () => {
      const pc = pcRef.current;
      if (!pc) return;
      try {
        const stats = await pc.getStats();
        let bytes = 0;
        let packetsSent = 0;
        let packetsLost = 0;
        let fps = 0;
        let width = 0;
        let height = 0;
        let rttMs = null;

        stats.forEach((report) => {
          if (
            (report.type === 'outbound-rtp' || report.type === 'inbound-rtp') &&
            report.kind === 'video'
          ) {
            bytes = report.bytesSent ?? report.bytesReceived ?? 0;
            packetsSent = report.packetsSent ?? report.packetsReceived ?? 0;
            fps = Math.round(report.framesPerSecond || 0);
            width = report.frameWidth || 0;
            height = report.frameHeight || 0;
          }
          if (report.type === 'remote-inbound-rtp' && report.kind === 'video') {
            packetsLost = report.packetsLost ?? 0;
            if (typeof report.roundTripTime === 'number') {
              rttMs = Math.round(report.roundTripTime * 1000);
            }
          }
          if (report.type === 'candidate-pair' && report.state === 'succeeded' && report.currentRoundTripTime) {
            rttMs = Math.round(report.currentRoundTripTime * 1000);
          }
        });

        const now = Date.now();
        const dt = (now - lastTime) / 1000;
        const bitrateMbps = lastBytes > 0 && dt > 0 ? (((bytes - lastBytes) * 8) / dt / 1_000_000).toFixed(2) : '0.00';

        const dSent = packetsSent - lastPacketsSent;
        const dLost = Math.max(0, packetsLost - lastPacketsLost);
        const lossPct = dSent + dLost > 0 ? (dLost / (dSent + dLost)) * 100 : 0;

        lastBytes = bytes;
        lastPacketsSent = packetsSent;
        lastPacketsLost = packetsLost;
        lastTime = now;

        setStreamStats({
          bitrateMbps,
          fps,
          resolution: width && height ? `${width}x${height}` : null,
          rttMs
        });

        // Auto-adaptive bitrate controller on Host
        if (roleRef.current === 'host' && streamQualityRef.current === 'auto' && isPlayingRef.current) {
          if (lossPct > 3.5 || (rttMs !== null && rttMs > 380)) {
            stepDownQualityTier((label) => `Network congested — adapted to ${label}`);
          } else if (
            lossPct < 0.4 &&
            (rttMs === null || rttMs < 110) &&
            !participantsRef.current.guest?.buffering &&
            now - lastQualityAdjustRef.current > 25000
          ) {
            const curIdx = TIER_ORDER.indexOf(activeTierRef.current);
            if (curIdx > 0) {
              const nextTier = TIER_ORDER[curIdx - 1];
              lastQualityAdjustRef.current = now;
              applyWebRTCQualityTier(nextTier);
            }
          }
        }
      } catch {
        // Ignore transient stats errors
      }
    }, 2000);

    return () => clearInterval(timer);
  }, [streamStatus, applyWebRTCQualityTier, stepDownQualityTier]);

  const handleStreamQualityChange = async (preset) => {
    setStreamQuality(preset);
    streamQualityRef.current = preset;
    const tierKey = preset === 'auto' ? 'medium' : preset;
    await applyWebRTCQualityTier(tierKey);
    showToast(preset === 'auto' ? 'Stream quality set to Auto Adaptive' : `Quality set to ${QUALITY_TIERS[tierKey]?.label}`);
  };

  // Host periodic timestamp heartbeat (every 2 seconds)
  useEffect(() => {
    if (role !== 'host') return;
    const interval = setInterval(() => {
      if (videoRef.current && socketRef.current?.connected && movieSelectedRef.current) {
        socketRef.current.emit('sync-heartbeat', {
          currentTime: transcodeOffsetRef.current + videoRef.current.currentTime,
          isPlaying: !videoRef.current.paused,
          playbackRate: videoRef.current.playbackRate
        });
      }
    }, 2000);
    return () => clearInterval(interval);
  }, [role]);

  // Start live FFmpeg fMP4 stream backed by Zero-Disk Source Bridge
  const startTranscodeStream = useCallback((startSec = 0, audioIdx = 0, autoPlayAfterLoad = false) => {
    const baseUrl = streamBaseUrlRef.current;
    const video = videoRef.current;
    if (!baseUrl || !video) return;

    const cleanStart = Math.max(0, Math.floor(startSec));
    transcodeFallbackActiveRef.current = true;
    setTranscodeBaseUrl(baseUrl);
    transcodeBaseUrlRef.current = baseUrl;
    transcodeOffsetRef.current = cleanStart;
    setVideoError('');
    setTranscodeStatus('Preparing live stream (0 MB server disk)...');

    const token = localStorage.getItem('wt_token') || '';
    const copyHevcFlag = allowHevcCopyRef.current ? 1 : 0;
    if (canPlayHandlerRef.current) {
      video.removeEventListener('canplay', canPlayHandlerRef.current);
      canPlayHandlerRef.current = null;
    }

    video.srcObject = null;
    video.src = `${baseUrl}?start=${cleanStart}&audio=${audioIdx}&copyHevc=${copyHevcFlag}&token=${encodeURIComponent(token)}`;
    video.load();

    const onReady = () => {
      canPlayHandlerRef.current = null;
      setTranscodeStatus(null);
      if (autoPlayAfterLoad) {
        video.play().catch(() => {});
      }
    };
    canPlayHandlerRef.current = onReady;
    video.addEventListener('canplay', onReady, { once: true });
  }, []);

  useEffect(() => {
    startTranscodeStreamRef.current = startTranscodeStream;
  }, [startTranscodeStream]);

  // Host selects local movie file -> Zero-Disk fast header probe -> Native Play or Live Stream
  const handleSelectLocalMovie = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || role !== 'host') return;

    bridgeClientRef.current?.abortAll();
    if (localObjectUrlRef.current) {
      URL.revokeObjectURL(localObjectUrlRef.current);
      localObjectUrlRef.current = null;
    }

    selectedFileRef.current = file;
    transcodeFallbackActiveRef.current = false;
    hevcRetriedRef.current = false;
    allowHevcCopyRef.current = false;
    transcodeOffsetRef.current = 0;
    selectedAudioTrackRef.current = 0;
    setAudioTracks([]);
    setSelectedAudioTrack(0);
    setAudioError('');
    setSubtitleTracks([]);
    setSelectedSubtitleTrack(null);
    setTranscodeBaseUrl(null);
    transcodeBaseUrlRef.current = null;
    streamBaseUrlRef.current = null;
    setTranscodeStatus('Inspecting movie codecs & audio tracks...');
    setVideoError('');
    movieSelectedRef.current = true;

    const meta = await extractVideoMetadata(file);
    setMovieMeta(meta);
    setDuration(meta.duration || 0);
    setCurrentTime(0);
    setIsPlaying(false);

    try {
      // Ensure signaling socket is connected so Source Bridge can stream file ranges
      if (!socketRef.current?.connected) {
        await new Promise((resolve) => {
          const sock = socketRef.current;
          if (!sock) return resolve();
          const timer = setTimeout(resolve, 2500);
          sock.once('connect', () => {
            clearTimeout(timer);
            resolve();
          });
        });
      }

      const regRes = await api.post(`/rooms/${roomId}/bridge/register`, {
        fileName: file.name,
        fileSize: file.size,
        mimeType: file.type,
        socketId: socketRef.current?.id || null
      });

      const data = regRes.data;
      bridgeClientRef.current?.setBridgeId(data.bridgeId);
      streamBaseUrlRef.current = resolveApiUrl(data.streamUrl);

      const finalMeta = {
        ...meta,
        duration: meta.duration > 0 ? meta.duration : data.duration || 0
      };
      setMovieMeta(finalMeta);
      setDuration(finalMeta.duration);
      socketRef.current?.emit('movie-selected', { movieMeta: finalMeta });

      const tracks = data.audioTracks || [];
      const subs = data.subtitleTracks || [];
      const defaultIdx = Math.max(0, tracks.findIndex((t) => t.isDefault));

      setAudioTracks(tracks);
      setSelectedAudioTrack(defaultIdx);
      selectedAudioTrackRef.current = defaultIdx;
      setSubtitleTracks(subs);
      setAudioError(tracks.length === 0 ? 'No audio tracks detected in this file.' : '');

      socketRef.current?.emit('audio-tracks-updated', {
        audioTracks: tracks,
        selectedAudioTrack: defaultIdx,
        subtitleTracks: subs
      });

      // Decide Native Direct P2P vs Zero-Disk Live Remux/Transcode
      if (data.browserPlayable && defaultIdx === 0) {
        setTranscodeStatus(null);
        const objectUrl = URL.createObjectURL(file);
        localObjectUrlRef.current = objectUrl;
        if (videoRef.current) {
          videoRef.current.srcObject = null;
          videoRef.current.src = objectUrl;
          videoRef.current.load();
        }
      } else {
        allowHevcCopyRef.current = data.videoCodec === 'hevc' && supportsNativeHevc();
        startTranscodeStream(0, defaultIdx, false);
      }
    } catch (err) {
      // Fallback to direct local blob play if probe endpoint failed
      setTranscodeStatus(null);
      socketRef.current?.emit('movie-selected', { movieMeta: meta });
      const objectUrl = URL.createObjectURL(file);
      localObjectUrlRef.current = objectUrl;
      if (videoRef.current) {
        videoRef.current.srcObject = null;
        videoRef.current.src = objectUrl;
        videoRef.current.load();
      }
      if (err?.response?.data?.error) {
        showToast(err.response.data.error);
      }
    }
  };

  // Playback controls (synchronized across both users)
  const handlePlayPause = async () => {
    const video = videoRef.current;
    if (!video || !movieMeta) return;

    if (role === 'host') {
      const liveTime = transcodeOffsetRef.current + video.currentTime;
      if (video.paused) {
        pausedForPeerBufferRef.current = false;
        setPausedForPartner(false);
        try {
          await video.play();
        } catch {
          video.muted = true;
          setMuted(true);
          await video.play().catch(() => {});
        }
        setIsPlaying(true);
        socketRef.current?.emit('sync-playback', {
          action: 'play',
          isPlaying: true,
          currentTime: liveTime,
          playbackRate: video.playbackRate
        });
        if (participantsRef.current.guest?.connected && streamStatus !== 'streaming') {
          startHostWebRTCStream(socketRef.current);
        }
      } else {
        video.pause();
        setIsPlaying(false);
        socketRef.current?.emit('sync-playback', {
          action: 'pause',
          isPlaying: false,
          currentTime: liveTime,
          playbackRate: video.playbackRate
        });
      }
    } else {
      // On mobile, first tap after autoplay-mute should unmute cleanly instead of pausing host
      if (guestAutoplayMutedRef.current) {
        guestAutoplayMutedRef.current = false;
        userMutedRef.current = false;
        setMuted(false);
        video.muted = !isPlaying;
        video.play().catch(() => {});
        return;
      }

      const nextPlaying = !isPlaying;
      setIsPlaying(nextPlaying);
      video.muted = !nextPlaying || userMutedRef.current;
      if (video.paused && video.srcObject) {
        video.play().catch(() => {});
      }

      socketRef.current?.emit('sync-playback', {
        action: nextPlaying ? 'play' : 'pause',
        isPlaying: nextPlaying,
        currentTime,
        playbackRate
      });
    }
  };

  const handleSeek = (targetTime) => {
    if (!movieMeta) return;
    setCurrentTime(targetTime);
    if (role === 'host' && videoRef.current) {
      if (transcodeBaseUrlRef.current) {
        const video = videoRef.current;
        const relTime = targetTime - transcodeOffsetRef.current;
        const buf = video.buffered;
        let isBuffered = false;
        for (let i = 0; i < buf.length; i++) {
          if (relTime >= buf.start(i) && relTime <= buf.end(i)) {
            isBuffered = true;
            break;
          }
        }
        if (isBuffered && relTime >= 0) {
          video.currentTime = relTime;
        } else {
          const shouldPlay = !video.paused || isPlayingRef.current;
          startTranscodeStream(targetTime, selectedAudioTrackRef.current, shouldPlay);
        }
      } else {
        videoRef.current.currentTime = targetTime;
      }
    }
    socketRef.current?.emit('sync-playback', {
      action: 'seek',
      isPlaying: isPlayingRef.current,
      currentTime: targetTime,
      playbackRate
    });
  };

  const handleSelectAudioTrack = async (trackIndex) => {
    const track = audioTracks.find((t) => t.index === trackIndex);
    if (!track) {
      setAudioError(`Audio track #${trackIndex + 1} is missing or unsupported in this file.`);
      return;
    }

    setAudioError('');
    setSelectedAudioTrack(trackIndex);
    selectedAudioTrackRef.current = trackIndex;
    socketRef.current?.emit('change-audio-track', { trackIndex });

    if (role === 'host' && streamBaseUrlRef.current && videoRef.current) {
      const resumeSec = Math.max(0, Math.floor(transcodeOffsetRef.current + videoRef.current.currentTime));
      const wasPlaying = !videoRef.current.paused || isPlayingRef.current;
      startTranscodeStream(resumeSec, trackIndex, wasPlaying);
    }
  };

  const handleSelectEmbeddedSubtitle = async (subTrack) => {
    if (!subTrack) return;
    setSubtitleLoading(true);
    try {
      const token = localStorage.getItem('wt_token') || '';
      const res = await api.get(`/rooms/${roomId}/subtitle/${subTrack.index}`, {
        params: { token },
        responseType: 'text'
      });
      if (subtitleObjectUrlRef.current) URL.revokeObjectURL(subtitleObjectUrlRef.current);
      const blob = new Blob([res.data], { type: 'text/vtt' });
      const url = URL.createObjectURL(blob);
      subtitleObjectUrlRef.current = url;
      setSubtitleUrl(url);
      setSelectedSubtitleTrack({ type: 'embedded', index: subTrack.index, label: subTrack.language });
      showToast(`Loaded ${subTrack.language} subtitles`);
    } catch {
      showToast('Could not extract embedded subtitle track');
    } finally {
      setSubtitleLoading(false);
    }
  };

  const handleUploadSubtitleFile = (file) => {
    if (!file) return;
    if (subtitleObjectUrlRef.current) URL.revokeObjectURL(subtitleObjectUrlRef.current);

    if (file.name.toLowerCase().endsWith('.srt')) {
      file.text().then((srt) => {
        const vtt = 'WEBVTT\n\n' + srt.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
        const blob = new Blob([vtt], { type: 'text/vtt' });
        const url = URL.createObjectURL(blob);
        subtitleObjectUrlRef.current = url;
        setSubtitleUrl(url);
        setSelectedSubtitleTrack({ type: 'file', label: file.name });
      });
    } else {
      const url = URL.createObjectURL(file);
      subtitleObjectUrlRef.current = url;
      setSubtitleUrl(url);
      setSelectedSubtitleTrack({ type: 'file', label: file.name });
    }
  };

  const handleClearSubtitles = () => {
    if (subtitleObjectUrlRef.current) {
      URL.revokeObjectURL(subtitleObjectUrlRef.current);
      subtitleObjectUrlRef.current = null;
    }
    setSubtitleUrl(null);
    setSelectedSubtitleTrack(null);
  };

  const handleSkip = (delta) => {
    const maxDur = duration || movieMeta?.duration || 0;
    const liveTime =
      role === 'host' && videoRef.current
        ? transcodeOffsetRef.current + videoRef.current.currentTime
        : currentTime;
    const nextTime = maxDur > 0 ? Math.max(0, Math.min(maxDur, liveTime + delta)) : Math.max(0, liveTime + delta);
    handleSeek(nextTime);
  };

  const handleRateChange = (nextRate) => {
    setPlaybackRate(nextRate);
    const liveTime =
      role === 'host' && videoRef.current
        ? transcodeOffsetRef.current + videoRef.current.currentTime
        : currentTime;
    if (role === 'host' && videoRef.current) {
      videoRef.current.playbackRate = nextRate;
    }
    socketRef.current?.emit('sync-playback', {
      action: 'rate',
      isPlaying: isPlayingRef.current,
      currentTime: liveTime,
      playbackRate: nextRate
    });
  };

  const handleVolumeChange = (val) => {
    setVolume(val);
    const nextMuted = val === 0;
    userMutedRef.current = nextMuted;
    guestAutoplayMutedRef.current = false;
    setMuted(nextMuted);
    if (videoRef.current) {
      videoRef.current.volume = val;
      videoRef.current.muted = role === 'guest' ? !isPlayingRef.current || nextMuted : nextMuted;
    }
  };

  const handleToggleMute = () => {
    const nextMuted = !muted;
    userMutedRef.current = nextMuted;
    guestAutoplayMutedRef.current = false;
    setMuted(nextMuted);
    if (videoRef.current) {
      videoRef.current.muted = role === 'guest' ? !isPlayingRef.current || nextMuted : nextMuted;
    }
    if (role === 'host' && nextMuted) {
      showToast('Host muted (unmute when watching so your friend hears audio)');
    }
  };

  const handleCopyInvite = () => {
    const tokenParam = inviteToken || roomInfo?.invite_token || '';
    const link = `${window.location.origin}/room/${roomId}?token=${tokenParam}`;
    navigator.clipboard.writeText(link);
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  };

  const handleResetInvite = async () => {
    if (role !== 'host') return;
    try {
      const res = await api.post(`/rooms/${roomId}/reset-invite`);
      const nextToken = res.data.invite_token;
      setRoomInfo((prev) => (prev ? { ...prev, invite_token: nextToken } : prev));
      socketRef.current?.emit('invite-reset');
      const link = `${window.location.origin}/room/${roomId}?token=${nextToken}`;
      navigator.clipboard.writeText(link);
      showToast('Invite link rotated & copied to clipboard');
    } catch {
      showToast('Failed to reset invite link');
    }
  };

  const handleCloseOrLeave = async () => {
    if (movieMeta && !hasSavedSessionRef.current && currentTimeRef.current >= 5) {
      hasSavedSessionRef.current = true;
      const partnerName = role === 'host' ? participants.guest?.username : participants.host?.username;
      await api
        .post(`/rooms/${roomId}/session`, {
          partner_name: partnerName || 'Friend',
          movie_title: movieMeta.title,
          duration_watched: currentTimeRef.current
        })
        .catch(() => {});
    }

    bridgeClientRef.current?.abortAll();
    if (role === 'host') {
      socketRef.current?.emit('close-room');
    }
    onExitRoom();
  };

  const handleResumeFromBufferWait = () => {
    if (role !== 'host' || !videoRef.current) return;
    pausedForPeerBufferRef.current = false;
    setPausedForPartner(false);
    videoRef.current.play().catch(() => {});
    setIsPlaying(true);
    socketRef.current?.emit('sync-playback', {
      action: 'play',
      isPlaying: true,
      currentTime: transcodeOffsetRef.current + videoRef.current.currentTime,
      playbackRate: videoRef.current.playbackRate
    });
  };

  if (roomError) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[#09090f] p-6 text-center">
        <div className="glass-panel max-w-md rounded-3xl p-8">
          <h2 className="text-xl font-bold text-white">Room Unavailable</h2>
          <p className="mt-2 text-sm text-zinc-400">{roomError}</p>
          <button
            onClick={onExitRoom}
            className="mt-6 rounded-xl gradient-accent px-6 py-2.5 text-sm font-semibold text-white"
          >
            Back to Dashboard
          </button>
        </div>
      </div>
    );
  }

  const peerBuffering = role === 'host' ? participants.guest?.buffering : participants.host?.buffering;

  return (
    <div className="min-h-screen bg-[#09090f]">
      <Navbar onNavigateHome={handleCloseOrLeave} />

      {toastMsg && (
        <div className="fixed bottom-5 left-1/2 z-50 -translate-x-1/2 rounded-full border border-purple-500/40 bg-[#141422]/95 px-4 py-2 text-xs font-medium text-purple-200 shadow-xl backdrop-blur-md">
          {toastMsg}
        </div>
      )}

      <main className="mx-auto max-w-[1600px] px-4 py-4 sm:px-6">
        {/* Top Room Bar */}
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/10 bg-white/[0.03] px-4 py-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-base font-bold text-white sm:text-lg">
                  {roomInfo?.room_name || 'Movie Room'}
                </h1>
                <span className="rounded-lg bg-purple-500/20 px-2 py-0.5 font-mono text-xs font-semibold text-purple-300">
                  #{roomId}
                </span>
              </div>
            </div>

            {role === 'host' && (
              <>
                <button
                  onClick={handleCopyInvite}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-purple-500/40 bg-purple-600/20 px-3 py-1.5 text-xs font-semibold text-purple-200 transition hover:bg-purple-600/30"
                >
                  {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                  {copied ? 'Link Copied!' : 'Copy Invite Link'}
                </button>
                <button
                  onClick={handleResetInvite}
                  title="Generate a fresh invite link and disconnect any current guest"
                  className="inline-flex items-center gap-1 rounded-xl border border-white/10 bg-white/5 px-2.5 py-1.5 text-xs font-medium text-zinc-300 transition hover:bg-white/10 hover:text-white"
                >
                  <ShieldAlert className="h-3.5 w-3.5 text-amber-400" />
                  <span className="hidden sm:inline">Reset Invite</span>
                </button>
              </>
            )}
          </div>

          {/* Connection & Stream Controls */}
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-medium ${
                isOnline && socketConnected
                  ? 'bg-emerald-500/15 text-emerald-300'
                  : 'bg-red-500/15 text-red-300'
              }`}
            >
              {isOnline && socketConnected ? <Wifi className="h-3.5 w-3.5" /> : <WifiOff className="h-3.5 w-3.5" />}
              {isOnline && socketConnected ? 'Connected' : 'Reconnecting...'}
            </span>

            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-medium ${
                streamStatus === 'streaming'
                  ? 'bg-blue-500/15 text-blue-300'
                  : streamStatus === 'connecting'
                  ? 'bg-amber-500/15 text-amber-300'
                  : 'bg-zinc-500/15 text-zinc-400'
              }`}
            >
              <Radio className="h-3.5 w-3.5" />
              {streamStatus === 'streaming'
                ? 'P2P Streaming'
                : streamStatus === 'connecting'
                ? 'Connecting P2P...'
                : 'Stream Idle'}
            </span>

            {streamStats && (
              <span
                className="hidden items-center gap-1.5 rounded-full border border-white/10 bg-white/5 px-2.5 py-1 font-mono text-[11px] text-zinc-300 xl:inline-flex"
                title="Live WebRTC Telemetry"
              >
                <Activity className="h-3 w-3 text-purple-400" />
                {streamStats.resolution || 'Live'} • {streamStats.fps}fps • {streamStats.bitrateMbps} Mbps
                {streamStats.rttMs !== null ? ` • ${streamStats.rttMs}ms` : ''}
              </span>
            )}

            {role === 'host' && (
              <label
                className="hidden cursor-pointer items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] font-medium text-zinc-300 hover:bg-white/10 sm:inline-flex"
                title="Automatically pause playback when your friend buffers"
              >
                <input
                  type="checkbox"
                  checked={autoPauseOnBuffer}
                  onChange={(e) => setAutoPauseOnBuffer(e.target.checked)}
                  className="accent-purple-500"
                />
                <PauseCircle className="h-3 w-3 text-purple-400" />
                Auto-Wait
              </label>
            )}

            {role === 'host' && streamStatus === 'streaming' && (
              <select
                value={streamQuality}
                onChange={(e) => handleStreamQualityChange(e.target.value)}
                className="rounded-xl border border-white/10 bg-[#141422] px-2.5 py-1 text-xs font-medium text-zinc-200 outline-none focus:border-purple-500"
                title="Stream Quality Preset"
              >
                <option value="auto">Auto ({QUALITY_TIERS[activeTier]?.label.split(' ')[0]})</option>
                <option value="high">HD (8 Mbps)</option>
                <option value="medium">Balanced (3 Mbps)</option>
                <option value="low">Smooth (1.5 Mbps)</option>
                <option value="saver">Data Saver (750 kbps)</option>
              </select>
            )}

            {role === 'guest' && movieMeta && (
              <button
                type="button"
                onClick={() => {
                  socketRef.current?.emit('request-quality-stepdown');
                  socketRef.current?.emit('request-stream-recovery', { reason: 'manual-resync' });
                  showToast('Refreshing stream & optimizing quality...');
                }}
                className="inline-flex items-center gap-1 rounded-xl border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-xs font-medium text-amber-200 transition hover:bg-amber-500/20"
                title="Resync stream and lower bitrate if buffering"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Fix Buffer</span>
              </button>
            )}

            <button
              onClick={handleCloseOrLeave}
              className="inline-flex items-center gap-1.5 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-1.5 font-semibold text-red-300 transition hover:bg-red-500/20"
            >
              {role === 'host' ? <Power className="h-3.5 w-3.5" /> : <LogOut className="h-3.5 w-3.5" />}
              {role === 'host' ? 'End Room' : 'Leave'}
            </button>
          </div>
        </div>

        {/* Main Grid: Video Left + Chat Right */}
        <div className="grid gap-4 lg:grid-cols-12">
          <div className={`space-y-4 ${theaterMode ? 'lg:col-span-12' : 'lg:col-span-9'}`}>
            <VideoPlayer
              videoRef={videoRef}
              isHost={role === 'host'}
              movieMeta={movieMeta}
              isPlaying={isPlaying}
              currentTime={currentTime}
              duration={duration}
              playbackRate={playbackRate}
              volume={volume}
              muted={muted}
              isBuffering={isBuffering}
              peerBuffering={peerBuffering}
              pausedForPartner={pausedForPartner}
              onResumeFromBufferWait={handleResumeFromBufferWait}
              videoError={videoError}
              transcodeStatus={transcodeStatus}
              reactions={reactions}
              audioTracks={audioTracks}
              selectedAudioTrack={selectedAudioTrack}
              audioError={audioError}
              subtitleTracks={subtitleTracks}
              selectedSubtitleTrack={selectedSubtitleTrack}
              subtitleUrl={subtitleUrl}
              subtitleLoading={subtitleLoading}
              theaterMode={theaterMode}
              isCrossOriginStream={Boolean(transcodeBaseUrl)}
              onToggleTheaterMode={() => setTheaterMode((t) => !t)}
              onSelectAudioTrack={handleSelectAudioTrack}
              onSelectEmbeddedSubtitle={handleSelectEmbeddedSubtitle}
              onUploadSubtitleFile={handleUploadSubtitleFile}
              onClearSubtitles={handleClearSubtitles}
              onSendReaction={(emoji) => socketRef.current?.emit('video-reaction', { emoji })}
              onPlayPause={handlePlayPause}
              onSeek={handleSeek}
              onSkip={handleSkip}
              onRateChange={handleRateChange}
              onVolumeChange={handleVolumeChange}
              onToggleMute={handleToggleMute}
              onLocalTimeUpdate={() => {
                if (role === 'host' && videoRef.current) {
                  setCurrentTime(transcodeOffsetRef.current + videoRef.current.currentTime);
                }
              }}
              onLoadedMetadata={() => {
                if (role !== 'host' || !videoRef.current) return;
                const v = videoRef.current;
                if (!transcodeFallbackActiveRef.current && isFinite(v.duration) && v.duration > 0) {
                  setDuration(v.duration);
                }
                if (v.videoWidth === 0 && v.readyState >= 1) {
                  if (!transcodeFallbackActiveRef.current && streamBaseUrlRef.current) {
                    startTranscodeStream(0, selectedAudioTrackRef.current, false);
                  } else if (transcodeFallbackActiveRef.current && allowHevcCopyRef.current && !hevcRetriedRef.current) {
                    hevcRetriedRef.current = true;
                    allowHevcCopyRef.current = false;
                    startTranscodeStream(transcodeOffsetRef.current, selectedAudioTrackRef.current, isPlayingRef.current);
                  }
                }
              }}
              onCanPlay={() => {
                setTranscodeStatus(null);
                if (role === 'host' && participantsRef.current.guest?.connected) {
                  startHostWebRTCStream(socketRef.current);
                }
              }}
              onBufferingChange={handleBufferingChange}
              onVideoError={() => {
                if (role !== 'host') return;
                if (!transcodeFallbackActiveRef.current && streamBaseUrlRef.current) {
                  startTranscodeStream(0, selectedAudioTrackRef.current, false);
                } else if (transcodeFallbackActiveRef.current && allowHevcCopyRef.current && !hevcRetriedRef.current) {
                  hevcRetriedRef.current = true;
                  allowHevcCopyRef.current = false;
                  startTranscodeStream(transcodeOffsetRef.current, selectedAudioTrackRef.current, isPlayingRef.current);
                } else {
                  setTranscodeStatus(null);
                  setVideoError(
                    'This browser could not decode the video stream. Try an MP4 (H.264/AAC), WebM, or MKV file.'
                  );
                }
              }}
              onFileSelect={handleSelectLocalMovie}
            />

            {/* Bottom Info Cards: Movie Selector + Participants */}
            <div className="grid gap-4 md:grid-cols-2">
              <div className="glass-panel flex items-center justify-between gap-4 rounded-2xl p-4">
                <div className="flex min-w-0 items-center gap-3.5">
                  {movieMeta?.thumbnail ? (
                    <img
                      src={movieMeta.thumbnail}
                      alt={movieMeta.title}
                      className="h-14 w-24 shrink-0 rounded-xl object-cover ring-1 ring-white/15"
                    />
                  ) : (
                    <div className="flex h-14 w-20 shrink-0 items-center justify-center rounded-xl bg-white/5 text-zinc-500">
                      <Film className="h-6 w-6" />
                    </div>
                  )}
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-white">
                      {movieMeta ? movieMeta.title : 'No movie selected'}
                    </p>
                    {movieMeta ? (
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-zinc-400">
                        <span className="inline-flex items-center gap-1">
                          <Clock className="h-3 w-3" /> {formatTime(duration || movieMeta.duration)}
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <HardDrive className="h-3 w-3" /> {formatBytes(movieMeta.size)}
                        </span>
                        {transcodeBaseUrl && (
                          <span className="rounded bg-purple-500/20 px-1.5 py-0.5 text-[10px] font-medium text-purple-300">
                            Live Stream (0 MB Disk)
                          </span>
                        )}
                      </div>
                    ) : (
                      <p className="mt-0.5 text-xs text-zinc-500">Supports MP4, MKV, WebM, MOV, AVI</p>
                    )}
                  </div>
                </div>

                {role === 'host' && (
                  <label className="shrink-0 cursor-pointer rounded-xl gradient-accent px-4 py-2.5 text-xs font-semibold text-white shadow transition hover:opacity-95">
                    <span className="flex items-center gap-1.5">
                      <Upload className="h-3.5 w-3.5" />
                      {movieMeta ? 'Change Movie' : 'Select Movie'}
                    </span>
                    <input
                      type="file"
                      accept="video/*,.mkv,.avi,.mov,.flv,.wmv,.ts,.m4v"
                      className="hidden"
                      onChange={handleSelectLocalMovie}
                    />
                  </label>
                )}
              </div>

              <div className="glass-panel rounded-2xl p-4">
                <div className="mb-2.5 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  <Users className="h-3.5 w-3.5 text-purple-400" /> Participants (Max 2)
                </div>
                <div className="grid grid-cols-2 gap-3">
                  {[
                    { label: 'Host', data: participants.host },
                    { label: 'Friend', data: participants.guest }
                  ].map((slot) => (
                    <div
                      key={slot.label}
                      className="flex items-center gap-2.5 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2"
                    >
                      <div className="relative">
                        <img
                          src={resolveAssetUrl(slot.data?.avatar_url, slot.label)}
                          alt={slot.label}
                          onError={(e) => {
                            e.currentTarget.src = `https://api.dicebear.com/7.x/avataaars/svg?seed=${encodeURIComponent(slot.label)}`;
                          }}
                          className={`h-8 w-8 rounded-full object-cover ${
                            slot.data ? 'opacity-100' : 'opacity-30 grayscale'
                          }`}
                        />
                        <span
                          className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-[#12121c] ${
                            slot.data?.connected ? 'bg-emerald-400' : 'bg-zinc-600'
                          }`}
                        />
                      </div>
                      <div className="min-w-0">
                        <p className="truncate text-xs font-semibold text-white">
                          {slot.data ? slot.data.username : `Waiting for ${slot.label}...`}
                        </p>
                        <p className="text-[10px] text-zinc-400">
                          {slot.label} •{' '}
                          {slot.data?.buffering
                            ? 'Buffering'
                            : slot.data?.connected
                            ? 'Connected'
                            : 'Disconnected'}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* Right Chat Panel */}
          <div className={theaterMode ? 'lg:col-span-12' : 'lg:col-span-3'}>
            <ChatPanel
              messages={messages}
              currentUserId={user?.id}
              typingUser={typingUser}
              isTheaterMode={theaterMode}
              onTypingChange={(typing) => socketRef.current?.emit('chat-typing', { typing })}
              onSendMessage={(msg) => socketRef.current?.emit('chat-message', { message: msg })}
            />
          </div>
        </div>
      </main>
    </div>
  );
}
