const CACHE_NAME = 'dodikfitness-v26-safeguards';
const APP_SHELL = [
  './',
  './index.html',
  './manifest.json',
  './icon.svg',
  './sync-config.js',
  './workout-sync.js',
  './supabase-2.121.0.js'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(APP_SHELL))
  );
});

self.addEventListener('message', event => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    event.waitUntil(self.skipWaiting());
  }
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith('dodikfitness-') && key !== CACHE_NAME).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;

  // Don't mix caches with other apps on the same origin. A temporary outage
  // (including HTTP 5xx) must not prevent a previously installed app loading.
  if (!url.href.startsWith(self.registration.scope)) return;
  event.respondWith((async () => {
    let response, failure;
    try {
      response = await fetch(request);
    } catch (error) {
      failure = error;
    }
    if (response?.ok) {
      try {
        const cache = await caches.open(CACHE_NAME);
        await cache.put(request, response.clone());
      } catch {
        // A full cache must not discard a valid network response.
      }
      return response;
    }
    if (response && response.status < 500) return response;
    try {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(request, {ignoreSearch:true});
      if (cached) return cached;
      if (request.mode === 'navigate') {
        const shell = await cache.match('./index.html');
        if (shell) return shell;
      }
    } catch {}
    if (response) return response;
    throw failure;
  })());
});


