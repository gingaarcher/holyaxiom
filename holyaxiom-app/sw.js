/**
 * HolyAxiom — Service Worker
 * Enables offline recording, caches core assets, queues blockchain txns.
 */

const CACHE    = 'holyaxiom-v1';
const PRECACHE = [
  './',
  './index.html',
  './verify.html',
  './css/app.css',
  './js/app.js',
  '../holyaxiom-core/index.js',
  '../holyaxiom-core/src/session.js',
  '../holyaxiom-core/src/chain.js',
  '../holyaxiom-core/src/moment.js',
  '../holyaxiom-core/src/verify.js',
  '../holyaxiom-core/src/crypto.js',
  '../holyaxiom-core/src/hardware.js',
];

// Install — precache app shell
self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE).then(c => c.addAll(PRECACHE))
      .then(() => self.skipWaiting())
  );
});

// Activate — clean old caches
self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Fetch — cache-first for app assets, network-first for RPC calls
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);

  // Never cache blockchain RPC calls
  if (url.hostname.includes('base') || url.pathname.includes('/rpc')) {
    e.respondWith(fetch(e.request).catch(() => new Response('{"error":"offline"}', { headers: { 'Content-Type': 'application/json' } })));
    return;
  }

  // Cache-first for app assets
  e.respondWith(
    caches.match(e.request).then(cached => cached ?? fetch(e.request).then(resp => {
      if (resp.ok) {
        const clone = resp.clone();
        caches.open(CACHE).then(c => c.put(e.request, clone));
      }
      return resp;
    }))
  );
});

// Background sync — queued blockchain submissions
self.addEventListener('sync', e => {
  if (e.tag === 'submit-proof') {
    e.waitUntil(flushProofQueue());
  }
});

async function flushProofQueue() {
  // Load queue from IndexedDB and submit each pending proof
  // TODO: wire to ProofRegistry contract submission
  console.log('[SW] Flushing proof submission queue…');
}

// Push notifications — proof challenged on-chain
self.addEventListener('push', e => {
  const data = e.data?.json() ?? {};
  e.waitUntil(
    self.registration.showNotification('HolyAxiom', {
      body: data.message ?? 'Your proof has activity',
      icon: '/icon-192.png',
      badge: '/icon-72.png',
      data: { url: data.url ?? '/' },
    })
  );
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(clients.openWindow(e.notification.data.url));
});
