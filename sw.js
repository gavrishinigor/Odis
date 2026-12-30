// Service worker ODIS: кэш оболочки приложения для работы без сети.
// Запросы к API (другие адреса) НЕ кэшируются и не трогаются.
const VERSION = '1.1.0'; // держать равным js/version.js (проверяется тестом)
const CACHE = `odis-shell-${VERSION}`;
const ASR_CACHE = 'odis-asr-sherpa-gigaam-v4-v1';
const SHELL = [
  './',
  'index.html',
  'manifest.webmanifest',
  'css/app.css',
  'css/caveat.ttf',
  'css/paper.jpg',
  'css/ink.svg',
  'js/launch.js',
  'js/app.js',
  'js/ui.js',
  'js/settings.js',
  'js/howto.js',
  'js/voice.js',
  'js/local-asr.js',
  'js/sherpa-worker.js',
  'js/pcm-worklet.js',
  'js/pcm-audio.js',
  'js/pcm-recorder.js',
  'js/voice-inbox.js',
  'js/version.js',
  'js/theme.js',
  'js/google.js',
  'js/calsync.js',
  'js/core/assistant.js',
  'js/core/brain.js',
  'js/core/dates.js',
  'js/core/folders.js',
  'js/core/rules.js',
  'js/core/store.js',
  'js/core/color.js',
  'js/core/gcal.js',
  'icons/icon-180.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((url) => new Request(url, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('message', (e) => {
  if (e.data === 'odis-version') e.ports[0]?.postMessage(VERSION);
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => (k.startsWith('odis-shell-') && k !== CACHE) || (k.startsWith('odis-asr-') && k !== ASR_CACHE)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // API провайдера и прочее — мимо кэша
  if (url.searchParams.has('odis-check')) return; // всегда проверяем свежую версию с сети
  // Large, pinned speech assets are lazy-downloaded once and survive app updates.
  if (url.pathname.includes('/asr/')) {
    const job=caches.open(ASR_CACHE).then(async cache=>{
      const cached=await cache.match(req,{ignoreSearch:true});
      if(cached)return {response:cached};
      const response=await fetch(req);
      return {response,cache,copy:response.ok?response.clone():null};
    });
    e.respondWith(job.then(x=>x.response));
    // Stream directly to the worker and cache in parallel; don't buffer a 64 MB
    // segment before the recognition engine can see its first byte.
    e.waitUntil(job.then(x=>x.copy?x.cache.put(req,x.copy).catch(()=>{}):undefined).catch(()=>{}));
    return;
  }

  // Страница: сначала сеть (чтобы обновления приходили), без сети — из кэша.
  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req)
        .then((res) => res.ok ? res : caches.match('index.html').then((r) => r || res))
        .catch(() => caches.match('index.html').then((r) => r || caches.match('./'))),
    );
    return;
  }

  // Versioned shell is immutable: don't mix new JS into an old cache.
  e.respondWith(caches.open(CACHE).then(async cache => {
    const cached = await cache.match(req, { ignoreSearch:true });
    if (cached) return cached;
    return fetch(req);
  }));
});
