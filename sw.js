// Service worker: keeps the site and its recordings on the device, so the
// recordings download once and the site works offline.
//
// - Recordings (audio/): served from the cache; fetched and stored on first
//   use. They are large and never change under the same name.
// - Everything else: fetched fresh from the network every time, with the
//   cached copy used only when offline. A new deploy is picked up at once.
//
// If a recording is ever replaced under the same file name, bump VERSION so
// devices drop their stored copy.
const VERSION = 'v1';
const SHELL = `hush-shell-${VERSION}`;
const AUDIO = `hush-audio-${VERSION}`;

const SHELL_FILES = [
  './', 'index.html', 'scene.html', 'manifest.webmanifest', 'css/style.css', 'css/scene.css',
  'js/app.js', 'js/scene.js', 'js/engine.js', 'js/samples.js', 'js/export.js',
  'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(SHELL_FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith('hush-') && key !== SHELL && key !== AUDIO) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

async function audio(req) {
  const cache = await caches.open(AUDIO);
  const hit = await cache.match(req.url);
  if (hit) return hit;
  const res = await fetch(req.url);
  // Only complete files: a partial (206) response must not be stored.
  if (res.status === 200) cache.put(req.url, res.clone()).catch(() => {});
  return res;
}

async function shell(req) {
  const cache = await caches.open(SHELL);
  try {
    const res = await fetch(req, { cache: 'no-cache' }); // revalidate, don't trust the HTTP cache
    if (res.status === 200) cache.put(req, res.clone()).catch(() => {});
    return res;
  } catch (err) {
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) return hit;
    throw err;
  }
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(url.pathname.includes('/audio/') && url.pathname.endsWith('.mp3') ? audio(req) : shell(req));
});
