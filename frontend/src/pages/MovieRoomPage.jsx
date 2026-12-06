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
import {
  ensureP2PServiceWorker,
  createP2PMediaHost,
  createP2PMediaGuest
} from '../utils/p2pMedia';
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
  const [transcodeStatus, setTranscodeStatus] = useState(null);
  const [transcodeBaseUrl, setTranscodeBaseUrl] = useState(null);
  const [audioTracks, setAudioTracks] = useState([]);
  const [selectedAudioTrack, setSelectedAudioTrack] = useState(0);
  const [audioError, setAudioError] = useState('');
  const [subtitleTracks, setSubtitleTracks] = useState([]);
  const [selectedSubtitleTrack, setSelectedSubtitleTrack] = useState(null);
  const [subtitleUrl, setSubtitleUrl] = useState(null);
  const [subtitleLoading, setSubtitleLoading] = useState(false);
  const [toastMsg, setToastMsg] = useState('');

  // Network & Transport state ('idle' | 'p2p-file' | 'shared-fmp4' | 'webrtc-stream')
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  const [socketConnected, setSocketConnected] = useState(false);
  const [streamStatus, setStreamStatus] = useState('idle'); // 'idle' | 'connecting' | 'streaming' | 'disconnected'
  const [transportMode, setTransportMode] = useState('idle');
  const [preferredMode, setPreferredMode] = useState('auto'); // 'auto' | 'p2p-file' | 'shared-fmp4' | 'webrtc-stream'
  const [measuredDrift, setMeasuredDrift] = useState(0);
  const [audioDelayMs, setAudioDelayMs] = useState(0);
  const [streamStats, setStreamStats] = useState(null);
  const [streamQuality, setStreamQuality] = useState('auto');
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
  const p2pHostRef = useRef(null);
  const p2pGuestRef = useRef(null);
  const p2pMediaIdRef = useRef(null);
  const p2pFileMetaRef = useRef(null);
  const supportsP2PFileRef = useRef(false);
  const p2pMovieFailedRef = useRef(false);
  const guestSupportsP2PFileRef = useRef(true);
  const guestForceWebRTCRef = useRef(false);
  const transportModeRef = useRef('idle');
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
  const hasSavedSessionRef = useRef(false);
  const currentTimeRef = useRef(0);
  const startTranscodeStreamRef = useRef(null);
  const canPlayHandlerRef = useRef(null);
  const lastAutoHeartbeatSeekRef = useRef(0);
  const browserPlayableRef = useRef(true);
  const preferredModeRef = useRef('auto');
  const audioDelayGraphRef = useRef(null);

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

  useEffect(() => {
    preferredModeRef.current = preferredMode;
  }, [preferredMode]);

  // Optional Web Audio DelayNode for lip-sync fine-tuning (inactive at 0ms for untouched native sync)
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    if (audioDelayMs <= 0) {
      if (audioDelayGraphRef.current?.delayNode) {
        audioDelayGraphRef.current.delayNode.delayTime.value = 0;
      }
      return;
    }

    try {
      const delaySec = Math.max(0, Math.min(1.5, audioDelayMs / 1000));
      if (!audioDelayGraphRef.current) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        const ctx = new AudioCtx();
        const delayNode = ctx.createDelay(2.0);
        delayNode.delayTime.value = delaySec;
        delayNode.connect(ctx.destination);

        if (video.srcObject) {
          const srcNode = ctx.createMediaStreamSource(video.srcObject);
          srcNode.connect(delayNode);
          video.muted = true;
          audioDelayGraphRef.current = { ctx, delayNode, srcNode, mode: 'stream' };
        } else {
          const srcNode = ctx.createMediaElementSource(video);
          srcNode.connect(delayNode);
          audioDelayGraphRef.current = { ctx, delayNode, srcNode, mode: 'element' };
        }
      } else {
        audioDelayGraphRef.current.delayNode.delayTime.value = delaySec;
        if (audioDelayGraphRef.current.ctx.state === 'suspended') {
          audioDelayGraphRef.current.ctx.resume().catch(() => {});
        }
      }
    } catch {
      // Ignore Web Audio unsupported errors
    }
  }, [audioDelayMs]);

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

  // Apply WebRTC encoding bitrate + resolution scaling for captureStream fallback mode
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
        pcRef.current.ondatachannel = null;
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
          if (roleRef.current === 'host' && transportModeRef.current === 'webrtc-stream') {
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
          if (transportModeRef.current !== 'shared-fmp4') {
            setStreamStatus('disconnected');
          }
        }
      };

      // Guest receives DataChannel for zero-desync P2P file streaming
      pc.ondatachannel = (event) => {
        if (roleRef.current === 'guest' && event.channel?.label === 'p2p-media') {
          p2pGuestRef.current?.attachChannel(event.channel);
          setStreamStatus('streaming');
        }
      };

      // Guest fallback MediaStream receiver (used when Service Worker / shared fMP4 isn't supported, e.g. iOS Safari)
      pc.ontrack = (event) => {
        if (roleRef.current === 'guest' && videoRef.current) {
          transportModeRef.current = 'webrtc-stream';
          setTransportMode('webrtc-stream');
          setTranscodeBaseUrl(null);
          transcodeBaseUrlRef.current = null;

          const remoteStream = event.streams?.[0] || new MediaStream([event.track]);
          const video = videoRef.current;
          video.removeAttribute('src');
          if (video.srcObject !== remoteStream) {
            video.srcObject = remoteStream;
          }
          setStreamStatus('streaming');

          // Keep fallback MediaStream continuously running (muted during pauses) to reduce keyframe freeze
          video.muted = !isPlayingRef.current || userMutedRef.current;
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

  // Host initiates either DataChannel P2P File Streaming (primary, 0ms lip-sync) or captureStream fallback
  const startHostWebRTC = useCallback(
    async (socket, { forceRenegotiate = false, forceCaptureFallback = false } = {}) => {
      if (roleRef.current !== 'host' || !videoRef.current || !movieSelectedRef.current || !socket?.connected) return;
      if (isOfferingRef.current && !forceRenegotiate) return;

      const wantDataChannel =
        !forceCaptureFallback &&
        preferredModeRef.current !== 'webrtc-stream' &&
        !transcodeBaseUrlRef.current &&
        Boolean(p2pMediaIdRef.current) &&
        guestSupportsP2PFileRef.current;

      // If using shared fMP4 stream and guest hasn't fallen back, guest loads the shared stream directly
      if (transcodeBaseUrlRef.current && !forceCaptureFallback && !guestForceWebRTCRef.current) {
        return;
      }

      if (!wantDataChannel && videoRef.current.readyState < 2 && videoRef.current.videoWidth === 0) {
        return;
      }

      try {
        isOfferingRef.current = true;

        // Avoid redundant renegotiation if already connected in the same mode & tracks
        const existingPc = pcRef.current;
        if (!forceRenegotiate && existingPc && existingPc.connectionState === 'connected') {
          if (wantDataChannel && transportModeRef.current === 'p2p-file') {
            isOfferingRef.current = false;
            return;
          }
        }

        setStreamStatus('connecting');
        const pc = createPeerConnection(socket);

        if (wantDataChannel) {
          transportModeRef.current = 'p2p-file';
          setTransportMode('p2p-file');
          const dc = pc.createDataChannel('p2p-media', { ordered: true });
          p2pHostRef.current?.attachChannel(dc);
        } else {
          transportModeRef.current = 'webrtc-stream';
          setTransportMode('webrtc-stream');
          const stream = captureVideoStream(videoRef.current);
          if (!stream || stream.getTracks().length === 0) {
            isOfferingRef.current = false;
            return;
          }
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
                  // Ignore
                }
              }
            });
          }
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

  // Guest helper: load direct P2P DataChannel file via Service Worker
  const loadGuestP2PFile = useCallback((meta) => {
    const video = videoRef.current;
    if (!video || !meta?.mediaId) return;
    transportModeRef.current = 'p2p-file';
    setTransportMode('p2p-file');
    transcodeBaseUrlRef.current = null;
    setTranscodeBaseUrl(null);
    transcodeOffsetRef.current = 0;
    p2pFileMetaRef.current = meta;
    p2pGuestRef.current?.setMediaMeta(meta);
    setVideoError('');
    setTranscodeStatus(null);
    video.srcObject = null;
    video.src = `/__p2p_media__/${encodeURIComponent(meta.mediaId)}`;
    video.load();
  }, []);

  // Guest helper: load shared muxed fMP4 live stream directly from server tee
  const loadGuestSharedFmp4 = useCallback((state) => {
    const video = videoRef.current;
    if (!video || !state?.streamUrl) return;
    transportModeRef.current = 'shared-fmp4';
    setTransportMode('shared-fmp4');
    const resolvedBase = resolveApiUrl(state.streamUrl);
    transcodeBaseUrlRef.current = resolvedBase;
    setTranscodeBaseUrl(resolvedBase);
    transcodeOffsetRef.current = Math.max(0, Number(state.startSec || 0));
    setVideoError('');
    setTranscodeStatus(null);

    const token = localStorage.getItem('wt_token') || '';
    video.srcObject = null;
    video.src = `${resolvedBase}?start=${transcodeOffsetRef.current}&audio=${Number(state.audioIdx || 0)}&copyHevc=${state.copyHevc ? 1 : 0}&role=guest&token=${encodeURIComponent(token)}`;
    video.load();
    setStreamStatus('streaming');
  }, []);

  // Guest smooth timeline interpolation ONLY when in MediaStream captureStream fallback
  useEffect(() => {
    if (role !== 'guest' || transportMode !== 'webrtc-stream' || !isPlaying || isBuffering || pausedForPartner) return;
    const timer = setInterval(() => {
      setCurrentTime((prev) => prev + 0.25 * playbackRate);
    }, 250);
    return () => clearInterval(timer);
  }, [role, transportMode, isPlaying, isBuffering, pausedForPartner, playbackRate]);

  // Debounced buffering status reporter + Guest stuck-buffer auto-recovery
  const handleBufferingChange = useCallback(
    (buffering) => {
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

        if (roleRef.current === 'guest' && transportModeRef.current === 'webrtc-stream') {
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
    },
    [showToast]
  );

  // Host: Auto-pause & wait when Partner buffers > 1.2s, then auto-resume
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
        showToast('Paused briefly while partner buffers...');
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

  // Validate room, register Service Worker P2P bridge, fetch ICE config, and connect Socket.IO
  useEffect(() => {
    let active = true;
    bridgeClientRef.current = createSourceBridgeClient({
      roomId,
      getFile: () => selectedFileRef.current
    });
    p2pHostRef.current = createP2PMediaHost({
      getFile: () => selectedFileRef.current,
      getMediaId: () => p2pMediaIdRef.current
    });
    p2pGuestRef.current = createP2PMediaGuest();

    async function initRoom() {
      try {
        const [roomRes, rtcCfg, swReady] = await Promise.all([
          api.get(`/rooms/${roomId}`, { params: inviteToken ? { token: inviteToken } : {} }),
          fetchRtcConfig(api),
          ensureP2PServiceWorker()
        ]);
        if (!active) return;
        rtcConfigRef.current = rtcCfg;
        supportsP2PFileRef.current = swReady;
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
          socket.emit(
            'join-room',
            { roomId, inviteToken, supportsP2PFile: supportsP2PFileRef.current },
            (resp) => {
              if (!active) return;
              if (resp?.error) {
                setRoomError(resp.error);
                return;
              }
              roleRef.current = resp.role;
              setRole(resp.role);
              setParticipants(resp.participants);
              setMessages(resp.messages || []);

              if (resp.participants?.guest) {
                guestSupportsP2PFileRef.current = Boolean(resp.participants.guest.supportsP2PFile);
              }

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
                if (resp.p2pFileMeta && supportsP2PFileRef.current) {
                  loadGuestP2PFile(resp.p2pFileMeta);
                  socket.emit('request-stream', { supportsP2PFile: true });
                } else if (resp.transcodeState && !guestForceWebRTCRef.current) {
                  loadGuestSharedFmp4(resp.transcodeState);
                } else {
                  socket.emit('request-stream', { supportsP2PFile: supportsP2PFileRef.current });
                }
              }

              if (resp.role === 'host' && movieSelectedRef.current && resp.participants?.guest?.connected) {
                startHostWebRTC(socket, { forceRenegotiate: true });
              }
            }
          );
        });

        socket.on('disconnect', () => {
          setSocketConnected(false);
        });

        socket.on('bridge-pull', (payload) => {
          bridgeClientRef.current?.handlePull(payload);
        });

        socket.on('participants-updated', (data) => {
          setParticipants(data);
          if (data?.guest && typeof data.guest.supportsP2PFile === 'boolean') {
            guestSupportsP2PFileRef.current = data.guest.supportsP2PFile;
          }
        });

        socket.on('peer-joined', ({ role: joinedRole, user: joinedUser }) => {
          showToast(`${joinedUser?.username || 'Your friend'} joined the room`);
          if (joinedRole === 'guest' && roleRef.current === 'host') {
            guestSupportsP2PFileRef.current = Boolean(joinedUser?.supportsP2PFile);
            guestForceWebRTCRef.current = false;
            if (movieSelectedRef.current) {
              if (transcodeBaseUrlRef.current && videoRef.current) {
                const liveSec = Math.max(0, Math.floor(transcodeOffsetRef.current + videoRef.current.currentTime));
                // Sync shared fMP4 stream cleanly if host already advanced > 3s past stream start
                if (liveSec - transcodeOffsetRef.current > 3) {
                  startTranscodeStreamRef.current?.(
                    liveSec,
                    selectedAudioTrackRef.current,
                    !videoRef.current.paused || isPlayingRef.current
                  );
                } else {
                  socket.emit('transcode-stream-sync', {
                    streamUrl: streamBaseUrlRef.current,
                    startSec: transcodeOffsetRef.current,
                    audioIdx: selectedAudioTrackRef.current,
                    copyHevc: allowHevcCopyRef.current ? 1 : 0
                  });
                }
              } else {
                startHostWebRTC(socket, { forceRenegotiate: true });
              }
            }
          }
        });

        socket.on('peer-disconnected', ({ role: leftRole }) => {
          if (leftRole === 'guest') {
            if (transportModeRef.current !== 'shared-fmp4') {
              setStreamStatus('idle');
            }
            setMeasuredDrift(0);
            pausedForPeerBufferRef.current = false;
            setPausedForPartner(false);
          } else if (leftRole === 'host') {
            setMeasuredDrift(0);
          }
        });

        socket.on('p2p-file-meta', (meta) => {
          if (roleRef.current !== 'guest' || !meta) return;
          p2pMovieFailedRef.current = false;
          if (supportsP2PFileRef.current) {
            loadGuestP2PFile(meta);
          } else {
            socket.emit('request-stream', { supportsP2PFile: false });
          }
        });

        socket.on('transcode-stream-sync', (state) => {
          if (roleRef.current !== 'guest' || !state) return;
          if (!guestForceWebRTCRef.current) {
            loadGuestSharedFmp4(state);
          }
        });

        socket.on('stream-requested', ({ supportsP2PFile, fallbackReason } = {}) => {
          if (roleRef.current !== 'host' || !movieSelectedRef.current) return;
          if (typeof supportsP2PFile === 'boolean') {
            guestSupportsP2PFileRef.current = supportsP2PFile;
          }
          if (fallbackReason === 'fmp4-error') {
            guestForceWebRTCRef.current = true;
          }
          if (
            supportsP2PFile === false &&
            fallbackReason !== 'fmp4-error' &&
            streamBaseUrlRef.current &&
            !guestForceWebRTCRef.current &&
            preferredModeRef.current !== 'webrtc-stream'
          ) {
            const liveTime = Math.max(0, Math.floor(transcodeOffsetRef.current + (videoRef.current?.currentTime || 0)));
            startTranscodeStreamRef.current?.(liveTime, selectedAudioTrackRef.current, isPlayingRef.current, true);
            return;
          }
          startHostWebRTC(socket, {
            forceRenegotiate: true,
            forceCaptureFallback: supportsP2PFile === false || Boolean(fallbackReason)
          });
        });

        socket.on('quality-stepdown-requested', () => {
          if (roleRef.current === 'host' && streamQualityRef.current === 'auto') {
            stepDownQualityTier((label) => `Adjusted quality to ${label} for partner`);
          }
        });

        socket.on('stream-recovery-requested', () => {
          if (roleRef.current === 'host' && movieSelectedRef.current) {
            if (transcodeBaseUrlRef.current && !guestForceWebRTCRef.current) {
              const liveTime = Math.max(0, Math.floor(transcodeOffsetRef.current + (videoRef.current?.currentTime || 0)));
              startTranscodeStreamRef.current?.(liveTime, selectedAudioTrackRef.current, isPlayingRef.current, true);
            } else {
              startHostWebRTC(socket, { forceRenegotiate: true });
            }
          }
        });

        socket.on('movie-updated', (meta) => {
          setMovieMeta(meta);
          setDuration(meta.duration || 0);
          setCurrentTime(0);
          setMeasuredDrift(0);
          setIsPlaying(false);
          setIsBuffering(false);
          isBufferingRef.current = false;
          guestForceWebRTCRef.current = false;
          p2pMovieFailedRef.current = false;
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
            const wasPlaying = !video.paused || isPlayingRef.current;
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
            if ((roleRef.current === 'host' || transportModeRef.current !== 'webrtc-stream') && video.playbackRate !== nextRate) {
              video.playbackRate = nextRate;
            }
          }

          if (typeof nextTime === 'number') {
            if (roleRef.current === 'host') {
              const liveHostTime = transcodeOffsetRef.current + video.currentTime;
              if (Math.abs(liveHostTime - nextTime) > 0.9) {
                if (transcodeBaseUrlRef.current) {
                  startTranscodeStreamRef.current?.(Math.max(0, Math.floor(nextTime)), selectedAudioTrackRef.current, Boolean(nextPlaying));
                  setCurrentTime(nextTime);
                  return;
                }
                video.currentTime = nextTime;
              }
            } else if (transportModeRef.current === 'p2p-file') {
              if (Math.abs(video.currentTime - nextTime) > 0.9 && video.readyState >= 1) {
                video.currentTime = nextTime;
              }
            } else if (transportModeRef.current === 'shared-fmp4') {
              const relTime = nextTime - transcodeOffsetRef.current;
              const liveGuestTime = transcodeOffsetRef.current + video.currentTime;
              if (Math.abs(liveGuestTime - nextTime) > 1.2 && relTime >= 0) {
                const buf = video.buffered;
                for (let i = 0; i < buf.length; i++) {
                  if (relTime >= buf.start(i) && relTime <= buf.end(i)) {
                    video.currentTime = relTime;
                    break;
                  }
                }
              }
            }
            setCurrentTime(nextTime);
          }

          if (nextPlaying) {
            pausedForPeerBufferRef.current = false;
            setPausedForPartner(false);
            setIsPlaying(true);
            if (roleRef.current === 'guest' && transportModeRef.current === 'webrtc-stream') {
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
              video.muted = userMutedRef.current;
              try {
                await video.play();
              } catch {
                video.muted = true;
                if (roleRef.current === 'guest') guestAutoplayMutedRef.current = true;
                setMuted(true);
                await video.play().catch(() => {});
              }
            }
          } else {
            setIsPlaying(false);
            if (roleRef.current === 'guest' && transportModeRef.current === 'webrtc-stream') {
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

        // Periodic heartbeat from host keeps guest aligned without introducing jitter
        socket.on('sync-heartbeat', ({ currentTime: hostTime, isPlaying: hostPlaying, playbackRate: hostRate }) => {
          if (roleRef.current !== 'guest' || !videoRef.current) return;
          const video = videoRef.current;

          setIsPlaying(hostPlaying);
          setPlaybackRate(hostRate);

          if (transportModeRef.current === 'webrtc-stream') {
            setCurrentTime(hostTime);
            setMeasuredDrift(0);
            if (video.srcObject) {
              video.muted = !hostPlaying || userMutedRef.current || guestAutoplayMutedRef.current || Boolean(audioDelayGraphRef.current);
              if (video.paused) video.play().catch(() => {});
            }
            return;
          }

          const guestLiveAtBeat = transcodeOffsetRef.current + (video.currentTime || 0);
          setMeasuredDrift(guestLiveAtBeat - Number(hostTime || 0));

          if (hostPlaying && video.paused && video.readyState >= 3) {
            video.muted = userMutedRef.current || guestAutoplayMutedRef.current;
            video.play().catch(() => {
              video.muted = true;
              guestAutoplayMutedRef.current = true;
              setMuted(true);
              video.play().catch(() => {});
            });
          } else if (!hostPlaying && !video.paused) {
            video.pause();
          }

          const now = Date.now();
          if (transportModeRef.current === 'p2p-file' && video.readyState >= 3) {
            if (video.playbackRate !== hostRate) video.playbackRate = hostRate;
            if (Math.abs(video.currentTime - hostTime) > 3.0 && now - lastAutoHeartbeatSeekRef.current > 6000) {
              lastAutoHeartbeatSeekRef.current = now;
              video.currentTime = hostTime;
            }
          } else if (transportModeRef.current === 'shared-fmp4' && video.readyState >= 3) {
            // Smooth rate micro-nudge for small drift (0.8s..3.5s) avoids breaking mobile fMP4 lip-sync
            const guestLive = transcodeOffsetRef.current + video.currentTime;
            const diff = hostTime - guestLive;
            if (hostPlaying && Math.abs(diff) > 0.8 && Math.abs(diff) <= 3.5) {
              const nudged = diff > 0 ? Math.min(1.06, hostRate * 1.05) : Math.max(0.94, hostRate * 0.95);
              if (Math.abs(video.playbackRate - nudged) > 0.01) video.playbackRate = nudged;
            } else if (Math.abs(video.playbackRate - hostRate) > 0.01) {
              video.playbackRate = hostRate;
            }
          }
        });

        // Guest sends live position so Host measures real drift cleanly at heartbeat arrival
        socket.on('guest-heartbeat', ({ currentTime: gTime }) => {
          if (roleRef.current === 'host' && videoRef.current) {
            const hostLiveAtBeat = transcodeOffsetRef.current + (videoRef.current.currentTime || 0);
            setMeasuredDrift(hostLiveAtBeat - Number(gTime || 0));
          }
        });

        // Partner clicked "Sync to Host" or "Sync to Friend" -> reply immediately with live playback state
        socket.on('sync-requested', ({ requesterName }) => {
          if (!videoRef.current || !movieMetaRef.current) return;
          const v = videoRef.current;
          const liveTime =
            roleRef.current === 'host' || transportModeRef.current !== 'webrtc-stream'
              ? transcodeOffsetRef.current + v.currentTime
              : currentTimeRef.current;

          socket.emit('sync-now-state', {
            currentTime: liveTime,
            isPlaying: roleRef.current === 'host' ? !v.paused : isPlayingRef.current,
            playbackRate: v.playbackRate || 1,
            transcodeState:
              roleRef.current === 'host' && transcodeBaseUrlRef.current
                ? {
                    streamUrl: streamBaseUrlRef.current,
                    startSec: transcodeOffsetRef.current,
                    audioIdx: selectedAudioTrackRef.current,
                    copyHevc: allowHevcCopyRef.current ? 1 : 0
                  }
                : null
          });
          if (requesterName) {
            showToast(`Sharing sync timestamp with ${requesterName}`);
          }
        });

        // Apply partner's live timestamp (Bidirectional Sync!)
        socket.on('sync-now-state', async (state) => {
          const video = videoRef.current;
          if (!video) return;
          const targetTime = Math.max(0, Number(state.currentTime || 0));

          setMeasuredDrift(0);
          setCurrentTime(targetTime);
          setPlaybackRate(state.playbackRate || 1);
          setIsPlaying(Boolean(state.isPlaying));

          if (roleRef.current === 'host') {
            // Host clicked "Sync to Friend" (vice versa!)
            if (transcodeBaseUrlRef.current) {
              startTranscodeStreamRef.current?.(Math.floor(targetTime), selectedAudioTrackRef.current, Boolean(state.isPlaying));
            } else {
              video.currentTime = targetTime;
              video.playbackRate = state.playbackRate || 1;
              if (state.isPlaying) await video.play().catch(() => {});
              else video.pause();
            }
            showToast(`Synced with ${state.senderName || 'Friend'} (${formatTime(targetTime)})`);
            return;
          }

          // Guest clicked "Sync to Host"
          if (transportModeRef.current === 'p2p-file') {
            video.currentTime = targetTime;
            video.playbackRate = state.playbackRate || 1;
            if (state.isPlaying) {
              video.muted = userMutedRef.current || guestAutoplayMutedRef.current;
              await video.play().catch(() => {});
            } else {
              video.pause();
            }
            showToast(`Synced with Host (${formatTime(targetTime)})`);
          } else if (transportModeRef.current === 'shared-fmp4' || state.transcodeState) {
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
              video.playbackRate = state.playbackRate || 1;
              if (state.isPlaying) await video.play().catch(() => {});
              else video.pause();
              showToast(`Synced with Host (${formatTime(targetTime)})`);
            } else if (state.transcodeState && Math.abs(Number(state.transcodeState.startSec || 0) - transcodeOffsetRef.current) > 1) {
              loadGuestSharedFmp4(state.transcodeState);
              showToast(`Syncing live stream to ${formatTime(targetTime)}...`);
            } else {
              // Host is far ahead on the same stream segment -> request clean keyframe restart at Host's live time
              socket.emit('request-stream-recovery', { reason: 'guest-shared-sync' });
              showToast(`Syncing live stream to ${formatTime(targetTime)}...`);
            }
          } else {
            socket.emit('request-stream', { supportsP2PFile: supportsP2PFileRef.current });
            showToast(`Synced with Host (${formatTime(targetTime)})`);
          }
        });

        // Host clicked "Pull Friend" -> align Guest directly to Host
        socket.on('force-sync-to-peer', async (state) => {
          if (roleRef.current !== 'guest' || !videoRef.current) return;
          const video = videoRef.current;
          const targetTime = Math.max(0, Number(state.currentTime || 0));
          setCurrentTime(targetTime);
          setMeasuredDrift(0);
          setIsPlaying(Boolean(state.isPlaying));
          setPlaybackRate(state.playbackRate || 1);

          if (transportModeRef.current === 'p2p-file') {
            video.currentTime = targetTime;
            video.playbackRate = state.playbackRate || 1;
            if (state.isPlaying) {
              video.muted = userMutedRef.current || guestAutoplayMutedRef.current;
              await video.play().catch(() => {});
            } else {
              video.pause();
            }
          } else if (transportModeRef.current === 'shared-fmp4') {
            const relTime = targetTime - transcodeOffsetRef.current;
            const buf = video.buffered;
            for (let i = 0; i < buf.length; i++) {
              if (relTime >= 0 && relTime >= buf.start(i) && relTime <= buf.end(i)) {
                video.currentTime = relTime;
                video.playbackRate = state.playbackRate || 1;
                if (state.isPlaying) await video.play().catch(() => {});
                else video.pause();
                break;
              }
            }
          }
          showToast(`Synced by ${state.senderName || 'Host'} (${formatTime(targetTime)})`);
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
      p2pHostRef.current?.cleanup();
      p2pGuestRef.current?.cleanup();
      if (localObjectUrlRef.current) URL.revokeObjectURL(localObjectUrlRef.current);
      if (subtitleObjectUrlRef.current) URL.revokeObjectURL(subtitleObjectUrlRef.current);
      if (audioDelayGraphRef.current?.ctx) {
        audioDelayGraphRef.current.ctx.close().catch(() => {});
      }
      if (pcRef.current) pcRef.current.close();
      if (socketRef.current) socketRef.current.disconnect();
    };
  }, [
    roomId,
    inviteToken,
    createPeerConnection,
    flushIceQueue,
    startHostWebRTC,
    stepDownQualityTier,
    loadGuestP2PFile,
    loadGuestSharedFmp4,
    showToast
  ]);

  // Live WebRTC Telemetry & Adaptive Bitrate (for captureStream fallback)
  useEffect(() => {
    if (streamStatus !== 'streaming' || !pcRef.current || transportMode === 'shared-fmp4') {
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
          if (report.type === 'data-channel' && transportModeRef.current === 'p2p-file') {
            bytes = report.bytesSent ?? report.bytesReceived ?? bytes;
          }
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

        if (
          roleRef.current === 'host' &&
          transportModeRef.current === 'webrtc-stream' &&
          streamQualityRef.current === 'auto' &&
          isPlayingRef.current
        ) {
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
  }, [streamStatus, transportMode, applyWebRTCQualityTier, stepDownQualityTier]);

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

  // Guest periodic timestamp heartbeat so Host sees Friend's live position & drift
  useEffect(() => {
    if (role !== 'guest') return;
    const interval = setInterval(() => {
      if (videoRef.current && socketRef.current?.connected && movieMetaRef.current) {
        const liveGuestTime =
          transportModeRef.current === 'webrtc-stream'
            ? currentTimeRef.current
            : transcodeOffsetRef.current + videoRef.current.currentTime;
        socketRef.current.emit('guest-heartbeat', {
          currentTime: liveGuestTime,
          isPlaying: !videoRef.current.paused
        });
      }
    }, 2000);
    return () => clearInterval(interval);
  }, [role]);

  // Start shared live FFmpeg fMP4 stream backed by Zero-Disk Source Bridge
  const startTranscodeStream = useCallback((startSec = 0, audioIdx = 0, autoPlayAfterLoad = false, refresh = false) => {
    const resolvedBase = streamBaseUrlRef.current;
    const video = videoRef.current;
    if (!resolvedBase || !video) return;

    const cleanStart = Math.max(0, Math.floor(startSec));
    transcodeFallbackActiveRef.current = true;
    transportModeRef.current = 'shared-fmp4';
    setTransportMode('shared-fmp4');
    p2pMediaIdRef.current = null;
    setTranscodeBaseUrl(resolvedBase);
    transcodeBaseUrlRef.current = resolvedBase;
    transcodeOffsetRef.current = cleanStart;
    setVideoError('');
    setTranscodeStatus('Preparing synced live stream (0 MB server disk)...');

    const token = localStorage.getItem('wt_token') || '';
    const copyHevcFlag = allowHevcCopyRef.current ? 1 : 0;
    if (canPlayHandlerRef.current) {
      video.removeEventListener('canplay', canPlayHandlerRef.current);
      canPlayHandlerRef.current = null;
    }

    video.srcObject = null;
    video.src = `${resolvedBase}?start=${cleanStart}&audio=${audioIdx}&copyHevc=${copyHevcFlag}&role=host&token=${encodeURIComponent(token)}${refresh ? '&refresh=1' : ''}`;
    video.load();

    // Broadcast shared stream state so guest connects directly to the exact same FFmpeg output
    socketRef.current?.emit('transcode-stream-sync', {
      streamUrl: resolvedBase,
      startSec: cleanStart,
      audioIdx,
      copyHevc: copyHevcFlag
    });
    if (participantsRef.current.guest?.connected && !guestForceWebRTCRef.current) {
      setStreamStatus('streaming');
    }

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

  // Host selects local movie file -> Zero-Disk fast header probe -> P2P DataChannel or Shared Live Stream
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
    guestForceWebRTCRef.current = false;
    transcodeOffsetRef.current = 0;
    selectedAudioTrackRef.current = 0;
    p2pMediaIdRef.current = null;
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

      if (data.browserPlayable && defaultIdx === 0) {
        browserPlayableRef.current = true;
        const chosenMode =
          preferredModeRef.current === 'auto'
            ? guestSupportsP2PFileRef.current
              ? 'p2p-file'
              : streamBaseUrlRef.current
              ? 'shared-fmp4'
              : 'webrtc-stream'
            : preferredModeRef.current;

        if (chosenMode === 'shared-fmp4' && streamBaseUrlRef.current) {
          allowHevcCopyRef.current = data.videoCodec === 'hevc' && supportsNativeHevc();
          startTranscodeStream(0, defaultIdx, false);
        } else {
          setTranscodeStatus(null);
          const mediaId = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
          p2pMediaIdRef.current = mediaId;
          transportModeRef.current = chosenMode === 'p2p-file' ? 'p2p-file' : 'webrtc-stream';
          setTransportMode(transportModeRef.current);

          const objectUrl = URL.createObjectURL(file);
          localObjectUrlRef.current = objectUrl;
          if (videoRef.current) {
            videoRef.current.srcObject = null;
            videoRef.current.src = objectUrl;
            videoRef.current.load();
          }

          if (chosenMode === 'p2p-file') {
            socketRef.current?.emit('p2p-file-meta', {
              mediaId,
              fileName: file.name,
              fileSize: file.size,
              mimeType: file.type || 'video/mp4'
            });
          } else if (socketRef.current && participantsRef.current.guest?.connected) {
            startHostWebRTC(socketRef.current, { forceRenegotiate: true, forceCaptureFallback: true });
          }
        }
      } else {
        browserPlayableRef.current = false;
        allowHevcCopyRef.current = data.videoCodec === 'hevc' && supportsNativeHevc();
        startTranscodeStream(0, defaultIdx, false);
      }
    } catch (err) {
      browserPlayableRef.current = true;
      setTranscodeStatus(null);
      const mediaId = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      p2pMediaIdRef.current = mediaId;
      transportModeRef.current = guestSupportsP2PFileRef.current ? 'p2p-file' : 'webrtc-stream';
      setTransportMode(transportModeRef.current);

      socketRef.current?.emit('movie-selected', { movieMeta: meta });
      const objectUrl = URL.createObjectURL(file);
      localObjectUrlRef.current = objectUrl;
      if (videoRef.current) {
        videoRef.current.srcObject = null;
        videoRef.current.src = objectUrl;
        videoRef.current.load();
      }
      socketRef.current?.emit('p2p-file-meta', {
        mediaId,
        fileName: file.name,
        fileSize: file.size,
        mimeType: file.type || 'video/mp4'
      });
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
          startHostWebRTC(socketRef.current);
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
      if (guestAutoplayMutedRef.current) {
        guestAutoplayMutedRef.current = false;
        userMutedRef.current = false;
        setMuted(false);
        video.muted = transportModeRef.current === 'webrtc-stream' ? !isPlaying : false;
        video.play().catch(() => {});
        return;
      }

      const nextPlaying = !isPlaying;
      setIsPlaying(nextPlaying);
      if (transportModeRef.current === 'webrtc-stream') {
        video.muted = !nextPlaying || userMutedRef.current;
        if (video.paused && video.srcObject) video.play().catch(() => {});
      } else {
        if (nextPlaying) {
          video.muted = userMutedRef.current;
          video.play().catch(() => {});
        } else {
          video.pause();
        }
      }

      socketRef.current?.emit('sync-playback', {
        action: nextPlaying ? 'play' : 'pause',
        isPlaying: nextPlaying,
        currentTime: transcodeOffsetRef.current + video.currentTime || currentTime,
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
          socketRef.current?.emit('sync-playback', {
            action: 'seek',
            isPlaying: isPlayingRef.current,
            currentTime: targetTime,
            playbackRate
          });
          return;
        }
      } else {
        videoRef.current.currentTime = targetTime;
      }
    } else if (role === 'guest' && videoRef.current && transportModeRef.current === 'p2p-file') {
      videoRef.current.currentTime = targetTime;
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
      (role === 'host' || transportModeRef.current !== 'webrtc-stream') && videoRef.current
        ? transcodeOffsetRef.current + videoRef.current.currentTime
        : currentTime;
    const nextTime = maxDur > 0 ? Math.max(0, Math.min(maxDur, liveTime + delta)) : Math.max(0, liveTime + delta);
    handleSeek(nextTime);
  };

  const handleRateChange = (nextRate) => {
    setPlaybackRate(nextRate);
    const liveTime =
      (role === 'host' || transportModeRef.current !== 'webrtc-stream') && videoRef.current
        ? transcodeOffsetRef.current + videoRef.current.currentTime
        : currentTime;
    if ((role === 'host' || transportModeRef.current !== 'webrtc-stream') && videoRef.current) {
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
      videoRef.current.muted =
        role === 'guest' && transportModeRef.current === 'webrtc-stream'
          ? !isPlayingRef.current || nextMuted
          : nextMuted;
    }
  };

  const handleToggleMute = () => {
    const nextMuted = !muted;
    userMutedRef.current = nextMuted;
    guestAutoplayMutedRef.current = false;
    setMuted(nextMuted);
    if (videoRef.current) {
      videoRef.current.muted =
        role === 'guest' && transportModeRef.current === 'webrtc-stream'
          ? !isPlayingRef.current || nextMuted
          : nextMuted;
    }
    if (role === 'host' && nextMuted && transportModeRef.current === 'webrtc-stream') {
      showToast('Host muted (unmute so your friend hears audio)');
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
    p2pHostRef.current?.cleanup();
    p2pGuestRef.current?.cleanup();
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

  // Bidirectional Sync: match my player to partner's timestamp (Host->Friend or Friend->Host)
  const handleSyncToPartner = () => {
    if (!socketRef.current?.connected || !movieMeta) return;
    socketRef.current.emit('request-sync', { mode: 'sync-to-partner' });
    showToast(role === 'host' ? 'Syncing to Friend timestamp...' : 'Syncing to Host timestamp...');
  };

  // Host pulls Friend's player directly to Host's current timestamp
  const handlePullPartnerToMe = () => {
    if (role !== 'host' || !socketRef.current?.connected || !videoRef.current || !movieMeta) return;
    const liveHostTime = Math.max(0, transcodeOffsetRef.current + (videoRef.current.currentTime || 0));
    const currentlyPlaying = !videoRef.current.paused || isPlayingRef.current;

    if (transcodeBaseUrlRef.current) {
      startTranscodeStream(liveHostTime, selectedAudioTrackRef.current, currentlyPlaying, true);
    } else {
      socketRef.current.emit('request-sync', {
        mode: 'pull-partner',
        currentTime: liveHostTime,
        isPlaying: currentlyPlaying,
        playbackRate
      });
    }
    showToast(`Syncing Friend to ${formatTime(liveHostTime)}...`);
  };

  // Live transport switcher (Auto / P2P Direct / Synced Server / WebRTC Live)
  const handleTransportModeChange = (nextMode) => {
    setPreferredMode(nextMode);
    preferredModeRef.current = nextMode;

    if (role !== 'host' || !movieSelectedRef.current || !selectedFileRef.current || !videoRef.current) return;

    const video = videoRef.current;
    const liveTime = Math.max(0, transcodeOffsetRef.current + (video.currentTime || 0));
    const wasPlaying = !video.paused || isPlayingRef.current;

    const effectiveMode =
      nextMode === 'auto'
        ? guestSupportsP2PFileRef.current
          ? 'p2p-file'
          : streamBaseUrlRef.current
          ? 'shared-fmp4'
          : 'webrtc-stream'
        : nextMode;

    if (effectiveMode === 'shared-fmp4' && streamBaseUrlRef.current) {
      guestForceWebRTCRef.current = false;
      startTranscodeStream(liveTime, selectedAudioTrackRef.current, wasPlaying, true);
      showToast('Switched to Synced Server stream');
      return;
    }

    if (!browserPlayableRef.current) {
      showToast('This video codec requires Synced Server mode.');
      setPreferredMode('shared-fmp4');
      preferredModeRef.current = 'shared-fmp4';
      return;
    }

    guestForceWebRTCRef.current = effectiveMode === 'webrtc-stream';
    transcodeFallbackActiveRef.current = false;
    transcodeBaseUrlRef.current = null;
    setTranscodeBaseUrl(null);
    transcodeOffsetRef.current = 0;
    setTranscodeStatus(null);

    if (!localObjectUrlRef.current) {
      localObjectUrlRef.current = URL.createObjectURL(selectedFileRef.current);
    }

    const mediaId = p2pMediaIdRef.current || `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    p2pMediaIdRef.current = mediaId;
    transportModeRef.current = effectiveMode;
    setTransportMode(effectiveMode);

    video.srcObject = null;
    video.src = localObjectUrlRef.current;
    video.load();

    const onLoaded = () => {
      video.currentTime = liveTime;
      if (wasPlaying) video.play().catch(() => {});
      if (effectiveMode === 'p2p-file') {
        socketRef.current?.emit('p2p-file-meta', {
          mediaId,
          fileName: selectedFileRef.current.name,
          fileSize: selectedFileRef.current.size,
          mimeType: selectedFileRef.current.type || 'video/mp4'
        });
      } else if (socketRef.current && participantsRef.current.guest?.connected) {
        startHostWebRTC(socketRef.current, { forceRenegotiate: true, forceCaptureFallback: true });
      }
    };
    video.addEventListener('loadedmetadata', onLoaded, { once: true });
    showToast(effectiveMode === 'p2p-file' ? 'Switched to P2P Direct file stream' : 'Switched to WebRTC Live stream');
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
  const partnerConnected = Boolean(role === 'host' ? participants.guest?.connected : participants.host?.connected);
  const driftSeconds = partnerConnected && movieMeta ? measuredDrift : 0;
  const streamBadgeLabel =
    transportMode === 'p2p-file' && streamStatus === 'streaming'
      ? 'P2P Direct File (Exact Sync)'
      : transportMode === 'shared-fmp4' && streamStatus === 'streaming'
      ? 'Synced Live Stream (Exact A/V)'
      : streamStatus === 'streaming'
      ? 'P2P Streaming'
      : streamStatus === 'connecting'
      ? 'Connecting P2P...'
      : 'Stream Idle';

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
              {streamBadgeLabel}
            </span>

            {streamStats && (
              <span
                className="hidden items-center gap-1.5 rounded-full border border-white/10 bg-white/5 px-2.5 py-1 font-mono text-[11px] text-zinc-300 xl:inline-flex"
                title="Live WebRTC Telemetry"
              >
                <Activity className="h-3 w-3 text-purple-400" />
                {streamStats.resolution || 'P2P'} {streamStats.fps ? `• ${streamStats.fps}fps` : ''} • {streamStats.bitrateMbps} Mbps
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

            {role === 'host' && transportMode === 'webrtc-stream' && streamStatus === 'streaming' && (
              <select
                value={streamQuality}
                onChange={(e) => handleStreamQualityChange(e.target.value)}
                className="rounded-xl border border-white/10 bg-[#141422] px-2.5 py-1 text-xs font-medium text-zinc-200 outline-none focus:border-purple-500"
                title="Stream Quality Preset"
              >
                <option value="auto">Auto ({QUALITY_TIERS[activeTier]?.label.split(' ')[0]})</option>
                <option value="high">HD (8 Mbps)</option>
                <option value="medium">Balanced (2.5 Mbps)</option>
                <option value="low">Smooth (1.5 Mbps)</option>
                <option value="saver">Data Saver (750 kbps)</option>
              </select>
            )}

            {movieMeta && partnerConnected && (
              <div className="flex flex-wrap items-center gap-1.5">
                {role === 'host' ? (
                  <>
                    <button
                      type="button"
                      onClick={handleSyncToPartner}
                      className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-xs font-semibold transition ${
                        Math.abs(driftSeconds) >= 8
                          ? 'border-amber-400/50 bg-amber-500/20 text-amber-200 hover:bg-amber-500/30'
                          : 'border-indigo-500/30 bg-indigo-500/15 text-indigo-200 hover:bg-indigo-500/25'
                      }`}
                      title="Jump your video to Friend's current timestamp"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      <span>
                        Sync to Friend
                        {Math.abs(driftSeconds) >= 8 ? ` (${formatTime(Math.abs(Math.round(driftSeconds)))})` : ''}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={handlePullPartnerToMe}
                      className="inline-flex items-center gap-1 rounded-xl border border-emerald-500/30 bg-emerald-500/15 px-2.5 py-1.5 text-xs font-semibold text-emerald-200 transition hover:bg-emerald-500/25"
                      title="Sync Friend's video to your current timestamp"
                    >
                      <span>Pull Friend</span>
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={handleSyncToPartner}
                      className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                        Math.abs(driftSeconds) >= 8
                          ? 'border-amber-400/60 bg-amber-500/25 text-amber-100 hover:bg-amber-500/35'
                          : 'border-indigo-500/40 bg-indigo-500/20 text-indigo-100 hover:bg-indigo-500/30'
                      }`}
                      title="Jump directly to Host's current timestamp"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      <span>
                        Sync to Host
                        {Math.abs(driftSeconds) >= 8
                          ? ` (${formatTime(Math.abs(Math.round(driftSeconds)))} ${driftSeconds < 0 ? 'behind' : 'ahead'})`
                          : ''}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (transportModeRef.current === 'webrtc-stream') {
                          socketRef.current?.emit('request-quality-stepdown');
                          socketRef.current?.emit('request-stream-recovery', { reason: 'manual-resync' });
                        } else {
                          socketRef.current?.emit('request-stream', { supportsP2PFile: supportsP2PFileRef.current });
                        }
                        showToast('Reconnecting stream...');
                      }}
                      className="inline-flex items-center gap-1 rounded-xl border border-white/10 bg-white/5 px-2 py-1.5 text-xs font-medium text-zinc-300 transition hover:bg-white/10"
                      title="Reconnect video stream if buffering"
                    >
                      <Radio className="h-3.5 w-3.5" />
                      <span className="hidden md:inline">Reconnect</span>
                    </button>
                  </>
                )}
              </div>
            )}

            {role === 'host' && movieMeta && browserPlayableRef.current && (
              <select
                value={preferredMode}
                onChange={(e) => handleTransportModeChange(e.target.value)}
                className="rounded-xl border border-white/10 bg-zinc-900/90 px-2.5 py-1.5 text-xs text-zinc-200 outline-none focus:border-indigo-500/50"
                title="Stream Transport Mode (switch to Synced Server if mobile A/V goes out of sync)"
              >
                <option value="auto">Mode: Auto</option>
                <option value="p2p-file">Mode: P2P Direct (0ms)</option>
                <option value="shared-fmp4">Mode: Synced Server</option>
                <option value="webrtc-stream">Mode: WebRTC Live</option>
              </select>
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
              driftSeconds={driftSeconds}
              partnerConnected={partnerConnected}
              audioDelayMs={audioDelayMs}
              onChangeAudioDelay={setAudioDelayMs}
              onSyncToPartner={handleSyncToPartner}
              onPullPartnerToMe={handlePullPartnerToMe}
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
                if ((role === 'host' || transportModeRef.current !== 'webrtc-stream') && videoRef.current) {
                  setCurrentTime(transcodeOffsetRef.current + videoRef.current.currentTime);
                }
              }}
              onLoadedMetadata={() => {
                if (!videoRef.current) return;
                const v = videoRef.current;
                if (role === 'host') {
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
                } else if (transportModeRef.current === 'p2p-file') {
                  if (isFinite(v.duration) && v.duration > 0) {
                    setDuration(v.duration);
                  }
                  if (v.videoWidth === 0 && v.readyState >= 1 && !p2pMovieFailedRef.current) {
                    // Codec unsupported on guest hardware -> switch seamlessly to WebRTC captureStream fallback
                    p2pMovieFailedRef.current = true;
                    socketRef.current?.emit('request-stream', {
                      supportsP2PFile: false,
                      fallbackReason: 'codec-unsupported'
                    });
                  }
                }
              }}
              onCanPlay={() => {
                setTranscodeStatus(null);
                if (role === 'host' && participantsRef.current.guest?.connected) {
                  startHostWebRTC(socketRef.current);
                } else if (role === 'guest' && isPlayingRef.current && videoRef.current?.paused) {
                  videoRef.current.muted = userMutedRef.current;
                  videoRef.current.play().catch(() => {
                    videoRef.current.muted = true;
                    guestAutoplayMutedRef.current = true;
                    setMuted(true);
                    videoRef.current.play().catch(() => {});
                  });
                }
              }}
              onBufferingChange={handleBufferingChange}
              onVideoError={() => {
                if (role === 'guest') {
                  if (transportModeRef.current === 'p2p-file' && !p2pMovieFailedRef.current) {
                    p2pMovieFailedRef.current = true;
                    socketRef.current?.emit('request-stream', {
                      supportsP2PFile: false,
                      fallbackReason: 'p2p-file-error'
                    });
                  } else if (transportModeRef.current === 'shared-fmp4' && !guestForceWebRTCRef.current) {
                    guestForceWebRTCRef.current = true;
                    socketRef.current?.emit('request-stream', {
                      supportsP2PFile: false,
                      fallbackReason: 'fmp4-error'
                    });
                  }
                  return;
                }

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
                            Synced Stream (0 MB Disk)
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
