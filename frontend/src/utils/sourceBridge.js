import { resolveApiUrl } from './api';

// Client-side handler for Zero-Disk Source Bridge byte-range requests.
// Streams only requested 512 KB slices from the host's local File object over HTTPS
// without ever uploading or storing multi-GB movies on server disk.

export function createSourceBridgeClient({ roomId, getFile, onBytesSent }) {
  const activeControllers = new Map();
  let currentBridgeId = null;

  const setBridgeId = (bridgeId) => {
    abortAll();
    currentBridgeId = bridgeId;
  };

  const abortAll = () => {
    for (const ctrl of activeControllers.values()) {
      ctrl.abort();
    }
    activeControllers.clear();
  };

  const handlePull = async ({ bridgeId, reqId, start, end }) => {
    const file = getFile();
    if (!file || (currentBridgeId && currentBridgeId !== bridgeId)) return;

    const token = localStorage.getItem('wt_token') || '';
    const controller = new AbortController();
    activeControllers.set(reqId, controller);

    try {
      const slice = file.slice(start, end);
      const buffer = await slice.arrayBuffer();

      const resp = await fetch(
        resolveApiUrl(`/api/rooms/${roomId}/bridge/${bridgeId}/chunk?reqId=${encodeURIComponent(reqId)}`),
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/octet-stream'
          },
          body: buffer,
          signal: controller.signal
        }
      );

      if (resp.ok) {
        onBytesSent?.(buffer.byteLength);
      }
    } catch (err) {
      if (err?.name !== 'AbortError') {
        fetch(resolveApiUrl(`/api/rooms/${roomId}/bridge/${bridgeId}/fail`), {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ reqId, reason: err?.message || 'Chunk transfer failed' })
        }).catch(() => {});
      }
    } finally {
      activeControllers.delete(reqId);
    }
  };

  return {
    setBridgeId,
    abortAll,
    handlePull
  };
}
