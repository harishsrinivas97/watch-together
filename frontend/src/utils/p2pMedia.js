// WebRTC DataChannel Byte-Range Media Streamer + Service Worker Bridge
// Streams raw MP4/WebM/MKV file slices directly from Host -> Guest with zero re-encoding
// and hardware-locked A/V lip-sync.

const SEND_SLICE_SIZE = 48 * 1024; // 48 KB SCTP-safe WebRTC DataChannel packet size
const PULL_WINDOW_SIZE = 256 * 1024; // 256 KB per Service Worker ReadableStream pull

function encodeFrame(headerObj, payloadUint8) {
  const headerBytes = new TextEncoder().encode(JSON.stringify(headerObj));
  const payloadLen = payloadUint8 ? payloadUint8.byteLength : 0;
  const out = new Uint8Array(4 + headerBytes.byteLength + payloadLen);
  const view = new DataView(out.buffer);
  view.setUint32(0, headerBytes.byteLength, false);
  out.set(headerBytes, 4);
  if (payloadUint8 && payloadLen > 0) {
    out.set(payloadUint8, 4 + headerBytes.byteLength);
  }
  return out.buffer;
}

function decodeFrame(arrayBuffer) {
  const view = new DataView(arrayBuffer);
  const headerLen = view.getUint32(0, false);
  const headerStr = new TextDecoder().decode(new Uint8Array(arrayBuffer, 4, headerLen));
  const header = JSON.parse(headerStr);
  const payload = new Uint8Array(arrayBuffer, 4 + headerLen);
  return { header, payload };
}

export async function ensureP2PServiceWorker() {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return false;
  }
  // iOS Safari media daemon bypasses Service Worker byte-range video requests
  if (/\b(iPhone|iPad|iPod)\b/i.test(navigator.userAgent)) {
    return false;
  }

  try {
    const reg = await navigator.serviceWorker.register('/sw.js');
    if (reg.waiting) {
      reg.waiting.postMessage({ type: 'SKIP_WAITING' });
    }
    await navigator.serviceWorker.ready;
    if (navigator.serviceWorker.controller) {
      return true;
    }

    return await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(Boolean(navigator.serviceWorker.controller)), 2500);
      navigator.serviceWorker.addEventListener(
        'controllerchange',
        () => {
          clearTimeout(timer);
          resolve(true);
        },
        { once: true }
      );
    });
  } catch {
    return false;
  }
}

export function createP2PMediaHost({ getFile, getMediaId }) {
  let activeDc = null;
  const abortedReqs = new Set();

  const waitForDrain = (dc) => {
    if (dc.bufferedAmount <= 512 * 1024) return Promise.resolve();
    return new Promise((resolve) => {
      dc.bufferedAmountLowThreshold = 128 * 1024;
      const onLow = () => {
        dc.removeEventListener('bufferedamountlow', onLow);
        dc.removeEventListener('close', onClose);
        resolve();
      };
      const onClose = () => {
        dc.removeEventListener('bufferedamountlow', onLow);
        dc.removeEventListener('close', onClose);
        resolve();
      };
      dc.addEventListener('bufferedamountlow', onLow);
      dc.addEventListener('close', onClose);
    });
  };

  const handleRangeRequest = async (dc, { reqId, mediaId, start, end }) => {
    const file = getFile();
    const currentId = getMediaId();
    if (!file || (currentId && mediaId !== currentId)) {
      dc.send(encodeFrame({ type: 'ERROR', reqId, message: 'Media not available' }));
      return;
    }

    const safeStart = Math.max(0, Number(start || 0));
    const safeEnd = Math.min(file.size, Number(end || file.size));
    let cursor = safeStart;

    try {
      while (cursor < safeEnd && !abortedReqs.has(reqId) && dc.readyState === 'open') {
        if (dc.bufferedAmount > 512 * 1024) {
          await waitForDrain(dc);
        }
        if (abortedReqs.has(reqId) || dc.readyState !== 'open') break;

        const sliceEnd = Math.min(safeEnd, cursor + SEND_SLICE_SIZE);
        const buf = await file.slice(cursor, sliceEnd).arrayBuffer();
        if (abortedReqs.has(reqId) || dc.readyState !== 'open') break;

        dc.send(encodeFrame({ type: 'CHUNK', reqId, offset: cursor }, new Uint8Array(buf)));
        cursor = sliceEnd;
      }

      if (!abortedReqs.has(reqId) && dc.readyState === 'open') {
        dc.send(encodeFrame({ type: 'END', reqId }));
      }
    } catch (err) {
      if (dc.readyState === 'open') {
        dc.send(encodeFrame({ type: 'ERROR', reqId, message: err?.message || 'Read error' }));
      }
    } finally {
      abortedReqs.delete(reqId);
    }
  };

  const attachChannel = (dc) => {
    activeDc = dc;
    dc.binaryType = 'arraybuffer';
    dc.onmessage = (event) => {
      if (typeof event.data !== 'string') return;
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === 'RANGE_REQ') {
          handleRangeRequest(dc, msg);
        } else if (msg.type === 'ABORT') {
          abortedReqs.add(msg.reqId);
        }
      } catch {
        // Ignore malformed control message
      }
    };
  };

  const cleanup = () => {
    abortedReqs.clear();
    if (activeDc) {
      activeDc.onmessage = null;
      activeDc = null;
    }
  };

  return { attachChannel, cleanup };
}

function parseRange(rangeHeader, totalSize) {
  if (!rangeHeader || !rangeHeader.startsWith('bytes=')) {
    return { isRange: false, start: 0, end: Math.max(0, totalSize - 1) };
  }
  const spec = rangeHeader.replace('bytes=', '').split(',')[0].trim();
  const [rawStart, rawEnd] = spec.split('-');
  let start;
  let end;
  if (rawStart === '') {
    start = Math.max(0, totalSize - Number(rawEnd));
    end = Math.max(0, totalSize - 1);
  } else {
    start = Number(rawStart);
    end = rawEnd ? Math.min(totalSize - 1, Number(rawEnd)) : Math.max(0, totalSize - 1);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= totalSize) {
    return { invalid: true };
  }
  return { isRange: true, start, end };
}

export function createP2PMediaGuest() {
  let mediaMeta = null; // { mediaId, fileName, fileSize, mimeType }
  let activeDc = null;
  let reqCounter = 0;
  const pendingWindows = new Map(); // reqId -> { port, onDone, onError }
  const activeStreams = new Set();

  const setMediaMeta = (meta) => {
    mediaMeta = meta;
  };

  const waitForChannel = () => {
    if (activeDc && activeDc.readyState === 'open') return Promise.resolve(activeDc);
    return new Promise((resolve, reject) => {
      const started = Date.now();
      const iv = setInterval(() => {
        if (activeDc && activeDc.readyState === 'open') {
          clearInterval(iv);
          resolve(activeDc);
        } else if (Date.now() - started > 20000) {
          clearInterval(iv);
          reject(new Error('WebRTC DataChannel unavailable'));
        }
      }, 100);
    });
  };

  const attachChannel = (dc) => {
    activeDc = dc;
    dc.binaryType = 'arraybuffer';
    dc.onmessage = (event) => {
      if (!(event.data instanceof ArrayBuffer)) return;
      try {
        const { header, payload } = decodeFrame(event.data);
        const pending = pendingWindows.get(header.reqId);
        if (!pending) return;

        if (header.type === 'CHUNK') {
          const copy = payload.slice().buffer;
          pending.port.postMessage({ type: 'CHUNK', chunk: copy }, [copy]);
        } else if (header.type === 'END') {
          pendingWindows.delete(header.reqId);
          pending.onDone();
        } else if (header.type === 'ERROR') {
          pendingWindows.delete(header.reqId);
          pending.onError(header.message);
        }
      } catch {
        // Ignore malformed frame
      }
    };
  };

  const onSwMessage = async (event) => {
    const data = event.data;
    if (!data || data.type !== 'P2P_FETCH' || !event.ports?.[0]) return;
    const port = event.ports[0];

    if (!mediaMeta || data.mediaId !== mediaMeta.mediaId || !mediaMeta.fileSize) {
      port.postMessage({ type: 'HEADERS', status: 404, headers: {} });
      return;
    }

    const parsed = parseRange(data.rangeHeader, mediaMeta.fileSize);
    if (parsed.invalid) {
      port.postMessage({
        type: 'HEADERS',
        status: 416,
        headers: { 'Content-Range': `bytes */${mediaMeta.fileSize}` }
      });
      return;
    }

    const { isRange, start, end } = parsed;
    const contentLength = end - start + 1;
    const headers = {
      'Accept-Ranges': 'bytes',
      'Content-Type': mediaMeta.mimeType || 'video/mp4',
      'Content-Length': String(contentLength)
    };
    if (isRange) {
      headers['Content-Range'] = `bytes ${start}-${end}/${mediaMeta.fileSize}`;
    }

    port.postMessage({
      type: 'HEADERS',
      status: isRange ? 206 : 200,
      headers
    });

    if (data.method === 'HEAD') return;

    let cursor = start;
    let aborted = false;
    let activeReqId = null;

    const streamState = {
      abort: () => {
        aborted = true;
        if (activeReqId && activeDc?.readyState === 'open') {
          try {
            activeDc.send(JSON.stringify({ type: 'ABORT', reqId: activeReqId }));
          } catch {
            // Ignore
          }
          pendingWindows.delete(activeReqId);
        }
      }
    };
    activeStreams.add(streamState);

    port.onmessage = async (msgEv) => {
      const msg = msgEv.data;
      if (!msg) return;

      if (msg.type === 'ABORT') {
        streamState.abort();
        activeStreams.delete(streamState);
        port.close();
        return;
      }

      if (msg.type === 'PULL') {
        if (aborted) return;
        if (cursor > end) {
          port.postMessage({ type: 'END' });
          activeStreams.delete(streamState);
          return;
        }

        try {
          const dc = await waitForChannel();
          if (aborted) return;

          const winStart = cursor;
          const winEnd = Math.min(end + 1, winStart + PULL_WINDOW_SIZE);
          const reqId = `r_${++reqCounter}`;
          activeReqId = reqId;

          await new Promise((resolve, reject) => {
            pendingWindows.set(reqId, {
              port,
              onDone: resolve,
              onError: (errMsg) => reject(new Error(errMsg || 'DataChannel pull failed'))
            });
            dc.send(JSON.stringify({ type: 'RANGE_REQ', reqId, mediaId: mediaMeta.mediaId, start: winStart, end: winEnd }));
          });

          activeReqId = null;
          cursor = winEnd;
          if (!aborted) {
            if (cursor > end) {
              port.postMessage({ type: 'END' });
              activeStreams.delete(streamState);
            } else {
              port.postMessage({ type: 'WINDOW_DONE' });
            }
          }
        } catch (err) {
          if (!aborted) {
            port.postMessage({ type: 'ERROR', message: err?.message || 'P2P stream failed' });
          }
          activeStreams.delete(streamState);
        }
      }
    };
  };

  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', onSwMessage);
  }

  const cleanup = () => {
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      navigator.serviceWorker.removeEventListener('message', onSwMessage);
    }
    for (const s of activeStreams) s.abort();
    activeStreams.clear();
    pendingWindows.clear();
    activeDc = null;
  };

  return { setMediaMeta, attachChannel, cleanup };
}
