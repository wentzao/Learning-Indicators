const CACHE_NAME = 'wentzao-learning-indicators-20261201-10';
const SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './assets/styles.css?v=20261201-7',
  './assets/teaching-tools.css?v=20261201-9',
  './assets/app.js?v=20261201-10',
  './assets/teaching-tools.js?v=20261201-10',
  './assets/vendor/perfect-freehand-1.2.3.js',
  './assets/wentzao-logo.webp',
  './assets/favicon.png',
  './assets/favicon.png?v=20261201',
  './assets/app-icon-192.png',
  './data/learning_indicators.json'
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(SHELL.map(url => new Request(url, { cache: 'reload' })))));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith('wentzao-learning-indicators-') && key !== CACHE_NAME) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  if (request.mode === 'navigate') {
    if (!['./', './index.html'].some(path => new URL(path, self.registration.scope).pathname === new URL(request.url).pathname)) return;
    event.respondWith(fetch(request).catch(() => caches.match('./')));
    return;
  }
  if (request.url === new URL('./data/learning_indicators.json', self.registration.scope).href) {
    event.respondWith(caches.open(CACHE_NAME).then(async cache => {
      try {
        const live = await fetch(request);
        if (live.ok) {
          await cache.put(request, live.clone());
          return live;
        }
        return (await cache.match(request)) || live;
      } catch (error) {
        const saved = await cache.match(request);
        if (saved) return saved;
        throw error;
      }
    }));
    return;
  }
  event.respondWith(caches.open(CACHE_NAME).then(async cache => {
    const cached = await cache.match(request);
    return cached || fetch(request);
  }));
});
