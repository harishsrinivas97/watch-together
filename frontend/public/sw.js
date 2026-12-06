// Service Worker for Zero-Desync P2P WebRTC DataChannel Byte-Range Video Streaming

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (!url.pathname.startsWith('/__p2p_media__/')) {
    return;
  }

  if (event.request.method !== 'GET' && event.request.method !== 'HEAD') {
    return;
  }

  event.respondWith(handleP2PMediaRequest(event));
});

async function handleP2PMediaRequest(event) {
  const url = new URL(event.request.url);
  const parts = url.pathname.split('/').filter(Boolean);
  const mediaId = parts[1] || '';
  const rangeHeader = event.request.headers.get('range') || '';
  const method = event.request.method;

  let client = event.clientId ? await self.clients.get(event.clientId) : null;
  if (!client) {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    client = all[0] || null;
  }

  if (!client) {
    return new Response('No active movie room window found', { status: 503 });
  }

  const channel = new MessageChannel();
  const port = channel.port1;

  return new Promise((resolve) => {
    let resolved = false;
    let streamController = null;
    let pullResolver = null;
    let closed = false;

    const cleanup = () => {
      if (closed) return;
      closed = true;
      try {
        port.postMessage({ type: 'ABORT' });
      } catch {
        // Ignore closed port
      }
      port.close();
    };

    const headerTimer = setTimeout(() => {
      if (!resolved) {
        resolved = true;
        cleanup();
        resolve(new Response('P2P stream timeout', { status: 504 }));
      }
    }, 15000);

    port.onmessage = (msgEvent) => {
      const data = msgEvent.data;
      if (!data) return;

      if (data.type === 'HEADERS') {
        clearTimeout(headerTimer);
        if (resolved) return;
        resolved = true;

        if (data.status >= 400 || method === 'HEAD') {
          cleanup();
          resolve(new Response(null, { status: data.status, headers: data.headers || {} }));
          return;
        }

        const stream = new ReadableStream({
          start(controller) {
            streamController = controller;
          },
          pull() {
            if (closed) return Promise.resolve();
            return new Promise((res) => {
              pullResolver = res;
              try {
                port.postMessage({ type: 'PULL' });
              } catch {
                res();
              }
            });
          },
          cancel() {
            if (pullResolver) {
              pullResolver();
              pullResolver = null;
            }
            cleanup();
          }
        });

        resolve(
          new Response(stream, {
            status: data.status,
            headers: data.headers
          })
        );
      } else if (data.type === 'CHUNK') {
        if (!closed && streamController && data.chunk) {
          streamController.enqueue(new Uint8Array(data.chunk));
        }
      } else if (data.type === 'WINDOW_DONE') {
        if (pullResolver) {
          const r = pullResolver;
          pullResolver = null;
          r();
        }
      } else if (data.type === 'END') {
        if (pullResolver) {
          const r = pullResolver;
          pullResolver = null;
          r();
        }
        if (!closed && streamController) {
          try {
            streamController.close();
          } catch {
            // Ignore already closed
          }
        }
        cleanup();
      } else if (data.type === 'ERROR') {
        clearTimeout(headerTimer);
        if (!resolved) {
          resolved = true;
          cleanup();
          resolve(new Response(data.message || 'Stream error', { status: 502 }));
          return;
        }
        if (pullResolver) {
          const r = pullResolver;
          pullResolver = null;
          r();
        }
        if (!closed && streamController) {
          try {
            streamController.error(new Error(data.message || 'P2P stream failed'));
          } catch {
            // Ignore
          }
        }
        cleanup();
      }
    };

    client.postMessage(
      {
        type: 'P2P_FETCH',
        mediaId,
        rangeHeader,
        method
      },
      [channel.port2]
    );
  });
}
