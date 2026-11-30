// WebRTC Peer-to-Peer Video Streaming Engine
// Uses STUN + optional TURN servers for NAT traversal across different internet networks.

export const RTC_CONFIG = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
    // Free public OpenRelay TURN servers for cross-network / mobile CGNAT traversal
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
    // Optional custom TURN server configured via environment variables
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

/**
 * Captures a MediaStream from the host's HTML5 <video> element playing a local file.
 * The local movie file never leaves the host's computer except as encrypted P2P WebRTC media frames.
 */
export function captureVideoStream(videoEl) {
  if (!videoEl) return null;
  if (typeof videoEl.captureStream === 'function') {
    return videoEl.captureStream();
  }
  if (typeof videoEl.mozCaptureStream === 'function') {
    return videoEl.mozCaptureStream();
  }
  throw new Error('Your browser does not support video.captureStream() for WebRTC streaming.');
}

/**
 * Generates a video thumbnail data URL from a local video file without uploading it.
 */
export function extractVideoMetadata(file) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const tempVideo = document.createElement('video');
    tempVideo.preload = 'metadata';
    tempVideo.muted = true;
    tempVideo.src = url;

    const cleanup = () => {
      URL.revokeObjectURL(url);
    };

    tempVideo.onloadedmetadata = () => {
      const duration = tempVideo.duration || 0;
      const seekTime = Math.min(5, duration * 0.1);
      tempVideo.currentTime = isFinite(seekTime) ? seekTime : 0;
    };

    tempVideo.onseeked = () => {
      let thumbnail = null;
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 320;
        canvas.height = 180;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(tempVideo, 0, 0, canvas.width, canvas.height);
        thumbnail = canvas.toDataURL('image/jpeg', 0.7);
      } catch {
        thumbnail = null;
      }
      const result = {
        title: file.name.replace(/\.[^/.]+$/, ''),
        duration: tempVideo.duration || 0,
        size: file.size,
        type: file.type || 'video/mp4',
        thumbnail
      };
      cleanup();
      resolve(result);
    };

    tempVideo.onerror = () => {
      cleanup();
      resolve({
        title: file.name.replace(/\.[^/.]+$/, ''),
        duration: 0,
        size: file.size,
        type: file.type || 'video/mp4',
        thumbnail: null
      });
    };
  });
}
