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
  Activity
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { api, getSocketUrl, formatBytes, formatTime } from '../utils/api';
import { RTC_CONFIG, captureVideoStream, extractVideoMetadata } from '../utils/webrtc';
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
  const [roomError, setRoomError] = useState('');
  const [copied, setCopied] = useState(false);

  // Playback & sync state
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [isBuffering, setIsBuffering] = useState(false);
  const [videoError, setVideoError] = useState('');
  const [transcodeProgress, setTranscodeProgress] = useState(null); // null or 0..100
  const [transcodeBaseUrl, setTranscodeBaseUrl] = useState(null);
  const [audioTracks, setAudioTracks] = useState([]);
  const [selectedAudioTrack, setSelectedAudioTrack] = useState(0);
  const [audioError, setAudioError] = useState('');
  const [toastMsg, setToastMsg] = useState('');

  // Network & WebRTC state
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  const [socketConnected, setSocketConnected] = useState(false);
  const [streamStatus, setStreamStatus] = useState('idle'); // 'idle' | 'connecting' | 'streaming' | 'disconnected'
  const [streamStats, setStreamStats] = useState(null); // { bitrateMbps, fps, resolution, rttMs }
  const [streamQuality, setStreamQuality] = useState('high'); // 'high' (8Mbps) | 'medium' (3Mbps) | 'low' (1.2Mbps)
  const [reactions, setReactions] = useState([]);

  // Refs
  const videoRef = useRef(null);
  const socketRef = useRef(null);
  const pcRef = useRef(null);
  const localObjectUrlRef = useRef(null);
  const selectedFileRef = useRef(null);
  const transcodeOffsetRef = useRef(0);
  const transcodeStartedRef = useRef(false);
  const transcodeBaseUrlRef = useRef(null);
  const selectedAudioTrackRef = useRef(0);
  const toastTimerRef = useRef(null);
  const suppressSyncRef = useRef(false);
  const roleRef = useRef(null);
  const movieSelectedRef = useRef(false);
  const isOfferingRef = useRef(false);

  const showToast = useCallback((msg) => {
    setToastMsg(msg);
    clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastMsg(''), 3000);
  }, []);

  // Monitor browser internet connectivity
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

  // Create or reset RTCPeerConnection
  const createPeerConnection = useCallback((socket) => {
    if (pcRef.current) {
      pcRef.current.close();
      pcRef.current = null;
    }

    const pc = new RTCPeerConnection(RTC_CONFIG);

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        socket.emit('webrtc-ice-candidate', { candidate: event.candidate });
      }
    };

    pc.onconnectionstatechange = () => {
      const state = pc.connectionState;
      if (state === 'connected') {
        setStreamStatus('streaming');
        // Re-apply high bitrate & maintain-resolution AFTER ICE/SDP negotiation completes
        if (roleRef.current === 'host') {
          pc.getSenders().forEach((sender) => {
            if (sender.track?.kind === 'video') {
              try {
                const params = sender.getParameters();
                if (!params.encodings || params.encodings.length === 0) params.encodings = [{}];
                params.encodings[0].maxBitrate = 2_000_000; // 2 Mbps smooth internet/mobile P2P default
                params.encodings[0].scaleResolutionDownBy = 1;
                params.degradationPreference = 'maintain-framerate';
                sender.setParameters(params).catch(() => {});
              } catch {
                // Ignore
              }
            }
          });
        }
      } else if (state === 'connecting') {
        setStreamStatus('connecting');
      } else if (state === 'disconnected' || state === 'failed' || state === 'closed') {
        setStreamStatus('disconnected');
      }
    };

    // Guest receives live MediaStream from Host
    pc.ontrack = (event) => {
      if (roleRef.current === 'guest' && videoRef.current) {
        const remoteStream = event.streams?.[0] || new MediaStream([event.track]);
        if (videoRef.current.srcObject !== remoteStream) {
          videoRef.current.srcObject = remoteStream;
        }
        setStreamStatus('streaming');
        videoRef.current.play().catch(() => {
          videoRef.current.muted = true;
          videoRef.current.play().catch(() => {});
        });
      }
    };

    pcRef.current = pc;
    return pc;
  }, []);

  // Host initiates WebRTC offer with local video stream tracks
  const startHostWebRTCStream = useCallback(
    async (socket) => {
      if (roleRef.current !== 'host' || !videoRef.current || !movieSelectedRef.current) return;
      if (isOfferingRef.current) return; // Prevent duplicate simultaneous offers (peer-joined + stream-requested)

      try {
        isOfferingRef.current = true;
        setStreamStatus('connecting');
        const stream = captureVideoStream(videoRef.current);
        if (!stream || stream.getTracks().length === 0) {
          isOfferingRef.current = false;
          return;
        }

        const pc = createPeerConnection(socket);
        stream.getTracks().forEach((track) => {
          const sender = pc.addTrack(track, stream);
          if (track.kind === 'video') {
            try {
              const params = sender.getParameters();
              if (!params.encodings || params.encodings.length === 0) {
                params.encodings = [{}];
              }
              params.encodings[0].maxBitrate = 2_000_000; // 2 Mbps smooth internet/mobile P2P default
              params.degradationPreference = 'maintain-framerate';
              sender.setParameters(params).catch(() => {});
            } catch {
              // Ignore if browser restricts setParameters before negotiation
            }
          }
        });

        // Prefer H.264 / VP9 over VP8 for sharper 1080p movie streaming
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
                // Ignore if codec preferences unsupported
              }
            }
          });
        }

        const offer = await pc.createOffer();
        // Set 2.5 Mbps SDP bandwidth cap so mobile/home internet streams smoothly without buffering
        const sdpWithBitrate = offer.sdp.replace(/(m=video .*\r\n)/g, '$1b=AS:2500\r\n');
        await pc.setLocalDescription({ type: offer.type, sdp: sdpWithBitrate });
        socket.emit('webrtc-offer', { offer: pc.localDescription });
      } catch (err) {
        console.error('WebRTC host offer error:', err);
        setStreamStatus('disconnected');
      } finally {
        setTimeout(() => {
          isOfferingRef.current = false;
        }, 1000);
      }
    },
    [createPeerConnection]
  );

  // Validate room & connect Socket.IO signaling
  useEffect(() => {
    let active = true;

    async function initRoom() {
      try {
        const res = await api.get(`/rooms/${roomId}`, {
          params: inviteToken ? { token: inviteToken } : {}
        });
        if (!active) return;
        setRoomInfo(res.data.room);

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
            }
            if (Array.isArray(resp.audioTracks)) {
              setAudioTracks(resp.audioTracks);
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

            // If guest reconnects while movie is already loaded, request stream
            if (resp.role === 'guest' && resp.movieMeta) {
              socket.emit('request-stream');
            }
            // If host reconnects and already has local file loaded, re-offer stream
            if (resp.role === 'host' && movieSelectedRef.current && resp.participants?.guest?.connected) {
              startHostWebRTCStream(socket);
            }
          });
        });

        socket.on('disconnect', () => {
          setSocketConnected(false);
        });

        socket.on('participants-updated', (data) => {
          setParticipants(data);
        });

        socket.on('peer-joined', ({ role: joinedRole, user: joinedUser }) => {
          showToast(`${joinedUser?.username || 'Your friend'} joined the room`);
          if (joinedRole === 'guest' && roleRef.current === 'host' && movieSelectedRef.current) {
            startHostWebRTCStream(socket);
          }
        });

        socket.on('stream-requested', () => {
          if (
            roleRef.current === 'host' &&
            movieSelectedRef.current &&
            pcRef.current?.connectionState !== 'connected'
          ) {
            startHostWebRTCStream(socket);
          }
        });

        socket.on('movie-updated', (meta) => {
          setMovieMeta(meta);
          setDuration(meta.duration || 0);
          setCurrentTime(0);
          setIsPlaying(false);
        });

        socket.on('audio-tracks-updated', ({ audioTracks: tracks, selectedAudioTrack: activeIdx }) => {
          setAudioTracks(tracks || []);
          setSelectedAudioTrack(Number(activeIdx || 0));
          selectedAudioTrackRef.current = Number(activeIdx || 0);
        });

        socket.on('change-audio-track', ({ trackIndex, senderRole }) => {
          const idx = Number(trackIndex || 0);
          setSelectedAudioTrack(idx);
          selectedAudioTrackRef.current = idx;
          if (senderRole === 'guest' && roleRef.current === 'host' && transcodeBaseUrlRef.current && videoRef.current) {
            const video = videoRef.current;
            const resumeSec = Math.max(0, Math.floor(transcodeOffsetRef.current + video.currentTime));
            const wasPlaying = !video.paused;
            transcodeOffsetRef.current = resumeSec;
            const token = localStorage.getItem('wt_token');
            video.src = `${transcodeBaseUrlRef.current}?start=${resumeSec}&audio=${idx}&token=${encodeURIComponent(token)}`;
            video.load();
            if (wasPlaying) {
              video.addEventListener('canplay', () => video.play().catch(() => {}), { once: true });
            }
          }
        });

        // WebRTC Signaling handlers
        socket.on('webrtc-offer', async ({ offer }) => {
          if (roleRef.current !== 'guest') return;
          try {
            setStreamStatus('connecting');
            const pc = createPeerConnection(socket);
            await pc.setRemoteDescription(new RTCSessionDescription(offer));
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
          } catch (err) {
            console.error('Error handling WebRTC answer:', err);
          }
        });

        socket.on('webrtc-ice-candidate', async ({ candidate }) => {
          if (!pcRef.current || !candidate) return;
          try {
            await pcRef.current.addIceCandidate(new RTCIceCandidate(candidate));
          } catch (err) {
            console.error('ICE candidate error:', err);
          }
        });

        // Real-time Playback Sync
        socket.on('sync-playback', async ({ isPlaying: nextPlaying, currentTime: nextTime, playbackRate: nextRate }) => {
          const video = videoRef.current;
          if (!video) return;
          suppressSyncRef.current = true;

          if (typeof nextRate === 'number' && video.playbackRate !== nextRate) {
            video.playbackRate = nextRate;
            setPlaybackRate(nextRate);
          }

          if (typeof nextTime === 'number' && roleRef.current === 'host') {
            const liveHostTime = transcodeOffsetRef.current + video.currentTime;
            if (Math.abs(liveHostTime - nextTime) > 0.8) {
              if (transcodeBaseUrlRef.current) {
                const startSec = Math.max(0, Math.floor(nextTime));
                transcodeOffsetRef.current = startSec;
                const token = localStorage.getItem('wt_token');
                video.src = `${transcodeBaseUrlRef.current}?start=${startSec}&audio=${selectedAudioTrackRef.current}&token=${encodeURIComponent(token)}`;
                video.load();
              } else {
                video.currentTime = nextTime;
              }
            }
          }
          if (typeof nextTime === 'number') {
            setCurrentTime(nextTime);
          }

          if (nextPlaying) {
            setIsPlaying(true);
            try {
              await video.play();
            } catch {
              // Autoplay policy fallback if unmuted before user interaction
              video.muted = true;
              await video.play().catch(() => {});
            }
          } else {
            setIsPlaying(false);
            video.pause();
          }

          setTimeout(() => {
            suppressSyncRef.current = false;
          }, 250);
        });

        // Periodic heartbeat from host keeps guest's UI timestamp & playbackRate locked
        socket.on('sync-heartbeat', ({ currentTime: hostTime, isPlaying: hostPlaying, playbackRate: hostRate }) => {
          if (roleRef.current === 'guest') {
            setCurrentTime(hostTime);
            setIsPlaying(hostPlaying);
            setPlaybackRate(hostRate);
            if (videoRef.current) {
              if (hostPlaying && videoRef.current.paused) {
                videoRef.current.play().catch(() => {});
              } else if (!hostPlaying && !videoRef.current.paused) {
                videoRef.current.pause();
              }
            }
          }
        });

        socket.on('chat-message', (msg) => {
          setMessages((prev) => [...prev, msg]);
        });

        socket.on('video-reaction', (reaction) => {
          const item = { ...reaction, left: 15 + Math.floor(Math.random() * 70) };
          setReactions((prev) => [...prev.slice(-12), item]);
          setTimeout(() => {
            setReactions((prev) => prev.filter((r) => r.id !== item.id));
          }, 2600);
        });

        socket.on('room-closed', ({ reason }) => {
          setRoomError(reason || 'The room has been closed.');
        });
      } catch (err) {
        if (!active) return;
        setRoomError(err.response?.data?.error || 'Unable to join room');
      }
    }

    initRoom();

    return () => {
      active = false;
      if (localObjectUrlRef.current) {
        URL.revokeObjectURL(localObjectUrlRef.current);
      }
      if (pcRef.current) {
        pcRef.current.close();
      }
      if (socketRef.current) {
        socketRef.current.disconnect();
      }
    };
  }, [roomId, inviteToken, createPeerConnection, startHostWebRTCStream]);

  // Live WebRTC Telemetry (Bitrate, FPS, Resolution, RTT) via RTCPeerConnection.getStats()
  useEffect(() => {
    if (streamStatus !== 'streaming' || !pcRef.current) {
      setStreamStats(null);
      return;
    }

    let lastBytes = 0;
    let lastTime = Date.now();

    const timer = setInterval(async () => {
      const pc = pcRef.current;
      if (!pc) return;
      try {
        const stats = await pc.getStats();
        let bytes = 0;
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
            fps = Math.round(report.framesPerSecond || 0);
            width = report.frameWidth || 0;
            height = report.frameHeight || 0;
          }
          if (report.type === 'candidate-pair' && report.state === 'succeeded' && report.currentRoundTripTime) {
            rttMs = Math.round(report.currentRoundTripTime * 1000);
          }
        });

        const now = Date.now();
        const dt = (now - lastTime) / 1000;
        const bitrateMbps = lastBytes > 0 && dt > 0 ? (((bytes - lastBytes) * 8) / dt / 1_000_000).toFixed(2) : '0.00';
        lastBytes = bytes;
        lastTime = now;

        setStreamStats({
          bitrateMbps,
          fps,
          resolution: width && height ? `${width}x${height}` : null,
          rttMs
        });
      } catch {
        // Ignore transient stats read errors
      }
    }, 2000);

    return () => clearInterval(timer);
  }, [streamStatus]);

  // Host dynamically adjusts WebRTC stream bitrate/resolution on the fly
  const handleStreamQualityChange = async (preset) => {
    setStreamQuality(preset);
    const pc = pcRef.current;
    if (!pc || role !== 'host') return;
    const maxBitrate = preset === 'high' ? 8_000_000 : preset === 'medium' ? 3_000_000 : 1_200_000;
    const scaleDown = preset === 'high' ? 1 : preset === 'medium' ? 1.5 : 2;

    for (const sender of pc.getSenders()) {
      if (sender.track?.kind === 'video') {
        try {
          const params = sender.getParameters();
          if (!params.encodings || params.encodings.length === 0) params.encodings = [{}];
          params.encodings[0].maxBitrate = maxBitrate;
          params.encodings[0].scaleResolutionDownBy = scaleDown;
          await sender.setParameters(params);
        } catch {
          // Ignore if unsupported
        }
      }
    }
  };

  // Host periodic timestamp heartbeat (every 2 seconds while playing)
  useEffect(() => {
    if (role !== 'host') return;
    const interval = setInterval(() => {
      if (videoRef.current && socketRef.current?.connected) {
        socketRef.current.emit('sync-heartbeat', {
          currentTime: transcodeOffsetRef.current + videoRef.current.currentTime,
          isPlaying: !videoRef.current.paused,
          playbackRate: videoRef.current.playbackRate
        });
      }
    }, 2000);
    return () => clearInterval(interval);
  }, [role]);

  // Automatic fallback to live FFmpeg transcoding when browser cannot decode MKV/H.265
  const startLiveTranscodeFallback = useCallback(async () => {
    const file = selectedFileRef.current;
    if (!file || roleRef.current !== 'host' || transcodeStartedRef.current) return;

    // On Render's free 512MB RAM tier, uploading multi-GB files for transcode will stall/OOM
    const isRenderFreeCloud = window.location.hostname.endsWith('.onrender.com');
    if (isRenderFreeCloud && file.size > 500 * 1024 * 1024) {
      setVideoError(
        `This file (${formatBytes(file.size)}) uses an unsupported codec (MKV/H.265) and is too large for free cloud transcoding. Please select an MP4 (H.264/AAC) or WebM file for instant P2P streaming.`
      );
      return;
    }

    transcodeStartedRef.current = true;
    setVideoError('');
    setTranscodeProgress(0);

    try {
      const CHUNK_SIZE = 20 * 1024 * 1024; // 20 MB chunks bypass proxy upload limits
      const totalChunks = Math.max(1, Math.ceil(file.size / CHUNK_SIZE));
      const uploadId = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

      for (let i = 0; i < totalChunks; i++) {
        const start = i * CHUNK_SIZE;
        const end = Math.min(file.size, start + CHUNK_SIZE);
        const blob = file.slice(start, end);

        const formData = new FormData();
        formData.append('chunk', blob);
        formData.append('uploadId', uploadId);
        formData.append('chunkIndex', String(i));

        await api.post(`/rooms/${roomId}/transcode-chunk`, formData, {
          headers: { 'Content-Type': 'multipart/form-data' }
        });

        setTranscodeProgress(Math.round(((i + 1) / totalChunks) * 100));
      }

      const res = await api.post(`/rooms/${roomId}/transcode-complete`, {
        uploadId,
        filename: file.name
      });

      const baseUrl = res.data.streamUrl;
      const detectedTracks = res.data.audioTracks || [];
      setTranscodeBaseUrl(baseUrl);
      transcodeBaseUrlRef.current = baseUrl;
      setAudioTracks(detectedTracks);
      setSelectedAudioTrack(0);
      selectedAudioTrackRef.current = 0;
      setAudioError(detectedTracks.length === 0 ? 'No playable audio tracks detected in this file.' : '');
      transcodeOffsetRef.current = 0;

      socketRef.current?.emit('audio-tracks-updated', {
        audioTracks: detectedTracks,
        selectedAudioTrack: 0
      });

      const token = localStorage.getItem('wt_token');
      if (videoRef.current) {
        videoRef.current.srcObject = null;
        videoRef.current.src = `${baseUrl}?start=0&audio=0&token=${encodeURIComponent(token)}`;
        videoRef.current.load();
      }
      setTranscodeProgress(null);

      if (participants.guest?.connected) {
        setTimeout(() => {
          startHostWebRTCStream(socketRef.current);
        }, 600);
      }
    } catch (err) {
      setTranscodeProgress(null);
      setVideoError(err.response?.data?.error || 'Live FFmpeg transcode failed. Please use an MP4 (H.264) or WebM file.');
    }
  }, [roomId, participants.guest?.connected, startHostWebRTCStream]);

  // Host selects local movie file (NEVER uploaded to server unless codec fallback is needed)
  const handleSelectLocalMovie = async (e) => {
    const file = e.target.files?.[0];
    if (!file || role !== 'host') return;

    if (localObjectUrlRef.current) {
      URL.revokeObjectURL(localObjectUrlRef.current);
    }

    selectedFileRef.current = file;
    transcodeStartedRef.current = false;
    transcodeOffsetRef.current = 0;
    selectedAudioTrackRef.current = 0;
    setAudioTracks([]);
    setSelectedAudioTrack(0);
    setAudioError('');
    setTranscodeBaseUrl(null);
    transcodeBaseUrlRef.current = null;
    setTranscodeProgress(null);
    setVideoError('');

    const objectUrl = URL.createObjectURL(file);
    localObjectUrlRef.current = objectUrl;
    movieSelectedRef.current = true;

    if (videoRef.current) {
      videoRef.current.srcObject = null;
      videoRef.current.src = objectUrl;
      videoRef.current.load();
    }

    const meta = await extractVideoMetadata(file);
    setMovieMeta(meta);
    setDuration(meta.duration || 0);
    setCurrentTime(0);
    setIsPlaying(false);

    socketRef.current?.emit('movie-selected', { roomId, movieMeta: meta });

    // Auto-transcode MKVs on localhost or self-hosted tunnels (not Render free tier) for multi-audio & H.265 support
    const isRenderCloud = window.location.hostname.endsWith('.onrender.com');
    const isMkvOrUnsupportedContainer = /\.(mkv|avi|wmv|flv|ts)$/i.test(file.name);
    if (!isRenderCloud && isMkvOrUnsupportedContainer) {
      startLiveTranscodeFallback();
      return;
    }

    // If friend is already in room, immediately establish P2P stream
    if (participants.guest?.connected) {
      // Wait briefly for video element to load metadata before capturing stream
      setTimeout(() => {
        startHostWebRTCStream(socketRef.current);
      }, 400);
    }
  };

  // Playback controls (synchronized across both users)
  const handlePlayPause = async () => {
    const video = videoRef.current;
    if (!video || !movieMeta) return;

    if (role === 'host') {
      if (video.paused) {
        await video.play();
        setIsPlaying(true);
        socketRef.current?.emit('sync-playback', {
          action: 'play',
          isPlaying: true,
          currentTime: video.currentTime,
          playbackRate: video.playbackRate
        });
        // Ensure WebRTC stream is active if guest is connected
        if (participants.guest?.connected && streamStatus !== 'streaming') {
          startHostWebRTCStream(socketRef.current);
        }
      } else {
        video.pause();
        setIsPlaying(false);
        socketRef.current?.emit('sync-playback', {
          action: 'pause',
          isPlaying: false,
          currentTime: video.currentTime,
          playbackRate: video.playbackRate
        });
      }
    } else {
      // Guest requests host to play/pause
      const nextPlaying = !isPlaying;
      setIsPlaying(nextPlaying);
      if (nextPlaying) video.play().catch(() => {});
      else video.pause();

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
      if (transcodeBaseUrl) {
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

        if (isBuffered) {
          video.currentTime = relTime;
        } else {
          const startSec = Math.max(0, Math.floor(targetTime));
          const shouldPlay = !video.paused || isPlaying;
          transcodeOffsetRef.current = startSec;
          const token = localStorage.getItem('wt_token');
          video.src = `${transcodeBaseUrl}?start=${startSec}&audio=${selectedAudioTrackRef.current}&token=${encodeURIComponent(token)}`;
          video.load();
          if (shouldPlay) {
            video.addEventListener(
              'canplay',
              () => {
                video.play().catch(() => {});
              },
              { once: true }
            );
          }
        }
      } else {
        videoRef.current.currentTime = targetTime;
      }
    }
    socketRef.current?.emit('sync-playback', {
      action: 'seek',
      isPlaying,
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

    if (role === 'host' && transcodeBaseUrl && videoRef.current) {
      const resumeSec = Math.max(0, Math.floor(transcodeOffsetRef.current + videoRef.current.currentTime));
      const wasPlaying = !videoRef.current.paused;
      transcodeOffsetRef.current = resumeSec;
      const token = localStorage.getItem('wt_token');

      videoRef.current.src = `${transcodeBaseUrl}?start=${resumeSec}&audio=${trackIndex}&token=${encodeURIComponent(token)}`;
      videoRef.current.load();
      if (wasPlaying) {
        videoRef.current.play().catch(() => {});
      }
    }
  };

  const handleSkip = (delta) => {
    const maxDur = duration || movieMeta?.duration || 0;
    const liveTime =
      role === 'host' && videoRef.current
        ? transcodeOffsetRef.current + videoRef.current.currentTime
        : currentTime;
    const nextTime = Math.max(0, Math.min(maxDur, liveTime + delta));
    handleSeek(nextTime);
  };

  const handleRateChange = (nextRate) => {
    setPlaybackRate(nextRate);
    if (videoRef.current) {
      videoRef.current.playbackRate = nextRate;
    }
    socketRef.current?.emit('sync-playback', {
      action: 'rate',
      isPlaying,
      currentTime,
      playbackRate: nextRate
    });
  };

  const handleCopyInvite = () => {
    const tokenParam = inviteToken || roomInfo?.invite_token || '';
    const link = `${window.location.origin}/room/${roomId}?token=${tokenParam}`;
    navigator.clipboard.writeText(link);
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  };

  const handleCloseOrLeave = async () => {
    if (movieMeta) {
      const partnerName = role === 'host' ? participants.guest?.username : participants.host?.username;
      await api
        .post(`/rooms/${roomId}/session`, {
          partner_name: partnerName || 'Friend',
          movie_title: movieMeta.title,
          duration_watched: currentTime
        })
        .catch(() => {});
    }

    if (role === 'host') {
      socketRef.current?.emit('close-room');
    }
    onExitRoom();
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
      <Navbar onNavigateHome={onExitRoom} />

      {toastMsg && (
        <div className="fixed bottom-5 left-1/2 z-50 -translate-x-1/2 rounded-full border border-purple-500/40 bg-[#141422]/95 px-4 py-2 text-xs font-medium text-purple-200 shadow-xl backdrop-blur-md">
          {toastMsg}
        </div>
      )}

      <main className="mx-auto max-w-[1600px] px-4 py-4 sm:px-6">
        {/* Top Room Bar */}
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/10 bg-white/[0.03] px-4 py-3">
          <div className="flex flex-wrap items-center gap-3">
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
              <button
                onClick={handleCopyInvite}
                className="inline-flex items-center gap-1.5 rounded-xl border border-purple-500/40 bg-purple-600/20 px-3 py-1.5 text-xs font-semibold text-purple-200 transition hover:bg-purple-600/30"
              >
                {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                {copied ? 'Link Copied!' : 'Copy Invite Link'}
              </button>
            )}
          </div>

          {/* Connection Status Pills */}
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
                className="hidden items-center gap-1.5 rounded-full border border-white/10 bg-white/5 px-2.5 py-1 font-mono text-[11px] text-zinc-300 md:inline-flex"
                title="Live WebRTC Telemetry"
              >
                <Activity className="h-3 w-3 text-purple-400" />
                {streamStats.resolution || 'Live'} • {streamStats.fps}fps • {streamStats.bitrateMbps} Mbps
                {streamStats.rttMs !== null ? ` • ${streamStats.rttMs}ms` : ''}
              </span>
            )}

            {role === 'host' && streamStatus === 'streaming' && (
              <select
                value={streamQuality}
                onChange={(e) => handleStreamQualityChange(e.target.value)}
                className="rounded-xl border border-white/10 bg-[#141422] px-2.5 py-1 text-xs font-medium text-zinc-200 outline-none focus:border-purple-500"
                title="Adaptive Stream Quality"
              >
                <option value="high">Quality: HD (8 Mbps)</option>
                <option value="medium">Quality: Balanced (3.5 Mbps)</option>
                <option value="low">Quality: Data Saver (1.2 Mbps)</option>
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
          <div className="space-y-4 lg:col-span-9">
            <VideoPlayer
              videoRef={videoRef}
              isHost={role === 'host'}
              movieMeta={movieMeta}
              isPlaying={isPlaying}
              currentTime={currentTime}
              duration={duration}
              playbackRate={playbackRate}
              isBuffering={isBuffering}
              peerBuffering={peerBuffering}
              videoError={videoError}
              transcodeProgress={transcodeProgress}
              reactions={reactions}
              audioTracks={audioTracks}
              selectedAudioTrack={selectedAudioTrack}
              audioError={audioError}
              onSelectAudioTrack={handleSelectAudioTrack}
              onSendReaction={(emoji) => socketRef.current?.emit('video-reaction', { emoji })}
              onPlayPause={handlePlayPause}
              onSeek={handleSeek}
              onSkip={handleSkip}
              onRateChange={handleRateChange}
              onLocalTimeUpdate={() => {
                if (role === 'host' && videoRef.current) {
                  setCurrentTime(transcodeOffsetRef.current + videoRef.current.currentTime);
                }
              }}
              onLoadedMetadata={() => {
                if (videoRef.current) {
                  if (
                    !transcodeStartedRef.current &&
                    isFinite(videoRef.current.duration) &&
                    videoRef.current.duration > 0
                  ) {
                    setDuration(videoRef.current.duration);
                  }
                  // Only trigger transcode fallback if videoWidth is 0 AND it's not an already-playing MP4/WebM
                  if (
                    videoRef.current.videoWidth === 0 &&
                    videoRef.current.readyState >= 1 &&
                    !transcodeStartedRef.current &&
                    !/\.(mp4|webm)$/i.test(selectedFileRef.current?.name || '')
                  ) {
                    startLiveTranscodeFallback();
                  }
                }
              }}
              onBufferingChange={(buffering) => {
                setIsBuffering(buffering);
                socketRef.current?.emit('buffering-status', { buffering });
              }}
              onVideoError={() => {
                if (!transcodeStartedRef.current) {
                  startLiveTranscodeFallback();
                } else {
                  setVideoError(
                    'Your browser cannot decode this video format/codec (e.g. MKV or H.265/HEVC). Please select an MP4 (H.264) or WebM (VP8/VP9) file.'
                  );
                }
              }}
              onFileSelect={handleSelectLocalMovie}
            />

            {/* Bottom Info Cards: Movie Selector + Movie Info + Participants */}
            <div className="grid gap-4 md:grid-cols-2">
              {/* Movie Info & Host File Picker */}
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
                          <Clock className="h-3 w-3" /> {formatTime(movieMeta.duration)}
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <HardDrive className="h-3 w-3" /> {formatBytes(movieMeta.size)}
                        </span>
                      </div>
                    ) : (
                      <p className="mt-0.5 text-xs text-zinc-500">Supports MP4 & WebM</p>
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

              {/* Participant Status Card */}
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
                          src={
                            slot.data?.avatar_url ||
                            `https://api.dicebear.com/7.x/avataaars/svg?seed=${slot.label}`
                          }
                          alt={slot.label}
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
          <div className="lg:col-span-3">
            <ChatPanel
              messages={messages}
              currentUserId={user?.id}
              onSendMessage={(msg) => socketRef.current?.emit('chat-message', { message: msg })}
            />
          </div>
        </div>
      </main>
    </div>
  );
}
