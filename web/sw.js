// TouchBends PWA Service Worker — network-first so updates show immediately, offline-capable once loaded.
const CACHE = 'touchbends-v145';
const PRECACHE = [
  './',
  './index.html',
  './styles.css?v=57',
  './manifest.json?v=2',
  './js/app.js?v=61',
  './js/audio-engine.js?v=12',
  './js/dfu-flasher.js?v=2',
  './js/bend-recipes.js?v=6',
  './js/worklet-processor.js',
  './dist/touchbends_dsp.wasm',
  './assets/faceplate.svg?v=17',
  './assets/pad_field.svg',
  './assets/icon.svg?v=2',
  './assets/icon-192.png?v=2',
  './assets/icon-512.png?v=2',
  './assets/loops/drums.wav',
  './assets/loops/bass.wav',
  './assets/loops/synth.wav?v=2',
  './assets/loops/keys.wav',
  './assets/loops/guitar.wav',
  './assets/loops/kalimba.wav',
  './assets/loops/voice.wav?v=3',
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(PRECACHE).catch(() => {})).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  e.respondWith(
    fetch(e.request)
      .then((resp) => {
        if (resp && resp.ok) {
          const copy = resp.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy)).catch(() => {});
        }
        return resp;
      })
      .catch(() => caches.match(e.request))
  );
});
