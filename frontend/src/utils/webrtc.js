// WebRTC Peer-to-Peer Video Streaming Engine
// Fetches runtime STUN/TURN config from backend with public fallback relays.

export const FALLBACK_RTC_CONFIG = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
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
    },
    ...(import.meta.env.VITE_TURN_URL
      ? [
          {
            urls: import.meta.env.VITE_TURN_URL,
            username: import.meta.env.VITE_TURN_USERNAME || '',
            credential: import.meta.env.VITE_TURN_PASSWORD || ''
          }
        ]
      : [])
  ],
  iceCandidatePoolSize: 10
};

export const QUALITY_TIERS = {
  high: { label: 'HD (8 Mbps)', maxBitrate: 8_000_000, scaleDown: 1 },
  medium: { label: 'Balanced (3 Mbps)', maxBitrate: 3_000_000, scaleDown: 1 },
  low: { label: 'Smooth (1.5 Mbps)', maxBitrate: 1_500_000, scaleDown: 1.5 },
  saver: { label: 'Data Saver (750 kbps)', maxBitrate: 750_000, scaleDown: 2 }
};

export const TIER_ORDER = ['high', 'medium', 'low', 'saver'];

export async function fetchRtcConfig(api) {
  try {
    const res = await api.get('/rooms/rtc-config');
    if (res.data?.iceServers?.length) {
      return res.data;
    }
  } catch {
    // Fallback gracefully
  }
  return FALLBACK_RTC_CONFIG;
}

export function supportsNativeHevc() {
  if (typeof MediaSource !== 'undefined' && typeof MediaSource.isTypeSupported === 'function') {
    if (
      MediaSource.isTypeSupported('video/mp4; codecs="hvc1.1.6.L93.B0"') ||
      MediaSource.isTypeSupported('video/mp4; codecs="hev1.1.6.L93.B0"')
    ) {
      return true;
    }
  }
  const v = document.createElement('video');
  return Boolean(
    v.canPlayType('video/mp4; codecs="hvc1.1.6.L93.B0"') === 'probably' ||
      v.canPlayType('video/mp4; codecs="hev1.1.6.L93.B0"') === 'probably'
  );
}

/**
 * Ensures host local mute/volume does not silence the Guest's WebRTC audio track.
 * Uses Web Audio API split when available, with safe fallback to raw captureStream().
 */
export function ensureAudioRouting(videoEl, audioRoutingRef) {
  if (!videoEl || audioRoutingRef.current?.el === videoEl) {
    return audioRoutingRef.current;
  }

  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;

    const ctx = new AudioCtx();
    const source = ctx.createMediaElementSource(videoEl);
    const localGain = ctx.createGain();
    const streamDest = ctx.createMediaStreamDestination();

    // Route 1: Host local speakers (respects local volume & mute independently)
    source.connect(localGain);
    localGain.connect(ctx.destination);

    // Route 2: Unattenuated audio straight to WebRTC stream destination
    source.connect(streamDest);

    audioRoutingRef.current = {
      el: videoEl,
      ctx,
      source,
      localGain,
      streamDest
    };
    return audioRoutingRef.current;
  } catch {
    return null;
  }
}

export function setLocalAudioGain(audioRoutingRef, volume, muted) {
  const routing = audioRoutingRef?.current;
  if (!routing?.localGain) return false;
  routing.localGain.gain.value = muted ? 0 : Math.max(0, Math.min(1, Number(volume ?? 1)));
  return true;
}

export function resumeAudioContext(audioRoutingRef) {
  const ctx = audioRoutingRef?.current?.ctx;
  if (ctx && ctx.state === 'suspended') {
    ctx.resume().catch(() => {});
  }
}

/**
 * Captures a MediaStream from the host's HTML5 <video> element playing a local file or live stream.
 */
export function captureVideoStream(videoEl, audioRoutingRef) {
  if (!videoEl) return null;

  let rawStream = null;
  if (typeof videoEl.captureStream === 'function') {
    rawStream = videoEl.captureStream();
  } else if (typeof videoEl.mozCaptureStream === 'function') {
    rawStream = videoEl.mozCaptureStream();
  } else {
    throw new Error('Your browser does not support video.captureStream() for WebRTC streaming.');
  }

  const routing = ensureAudioRouting(videoEl, audioRoutingRef);
  if (routing?.streamDest?.stream) {
    const videoTracks = rawStream.getVideoTracks();
    const audioTracks = routing.streamDest.stream.getAudioTracks();
    if (videoTracks.length > 0 || audioTracks.length > 0) {
      return new MediaStream([...videoTracks, ...audioTracks]);
    }
  }

  return rawStream;
}

/**
 * Generates a video thumbnail data URL and reads basic metadata from a local video file without uploading it.
 */
export function extractVideoMetadata(file) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const tempVideo = document.createElement('video');
    tempVideo.preload = 'metadata';
    tempVideo.muted = true;
    tempVideo.src = url;

    let finished = false;
    const fallbackResult = () => ({
      title: file.name.replace(/\.[^/.]+$/, ''),
      duration: 0,
      size: file.size,
      type: file.type || 'video/mp4',
      thumbnail: null
    });

    const cleanup = () => {
      clearTimeout(timeoutId);
      tempVideo.onloadedmetadata = null;
      tempVideo.onseeked = null;
      tempVideo.onerror = null;
      tempVideo.removeAttribute('src');
      tempVideo.load();
      URL.revokeObjectURL(url);
    };

    const done = (result) => {
      if (finished) return;
      finished = true;
      cleanup();
      resolve(result);
    };

    // Guard against unsupported containers (MKV/AVI/HEVC) hanging metadata read
    const timeoutId = setTimeout(() => {
      done({
        ...fallbackResult(),
        duration: isFinite(tempVideo.duration) ? tempVideo.duration || 0 : 0
      });
    }, 3500);

    tempVideo.onloadedmetadata = () => {
      const duration = isFinite(tempVideo.duration) ? tempVideo.duration || 0 : 0;
      const seekTime = duration > 0 ? Math.min(5, duration * 0.1) : 0;
      if (seekTime > 0) {
        tempVideo.currentTime = seekTime;
      } else {
        done({ ...fallbackResult(), duration });
      }
    };

    tempVideo.onseeked = () => {
      let thumbnail = null;
      try {
        if (tempVideo.videoWidth > 0 && tempVideo.videoHeight > 0) {
          const canvas = document.createElement('canvas');
          canvas.width = 320;
          canvas.height = 180;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(tempVideo, 0, 0, canvas.width, canvas.height);
          thumbnail = canvas.toDataURL('image/jpeg', 0.7);
        }
      } catch {
        thumbnail = null;
      }
      done({
        title: file.name.replace(/\.[^/.]+$/, ''),
        duration: isFinite(tempVideo.duration) ? tempVideo.duration || 0 : 0,
        size: file.size,
        type: file.type || 'video/mp4',
        thumbnail
      });
    };

    tempVideo.onerror = () => {
      done(fallbackResult());
    };
  });
}
