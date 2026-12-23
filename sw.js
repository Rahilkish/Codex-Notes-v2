// Service worker: offline app shell only. It never touches Supabase or any cross-origin request, and it never
// caches API responses or user data (those live in IndexedDB). Updates are applied only when the user taps "Update now".
// BUMP `VERSION` on every deploy (and js/version.js to match) so installed copies notice the new files.
const VERSION = '1.0.4';
const CACHE = `hg-shell-${VERSION}`;

// Must all cache successfully, otherwise the install fails and the previous version keeps running.
const REQUIRED = [
  './', 'index.html', 'style.css', 'manifest.webmanifest',
  'js/app.js', 'js/version.js', 'js/util.js', 'js/logic.js', 'js/store.js', 'js/sync.js',
  'js/dialogs.js', 'js/slider.js', 'js/tasks.js', 'js/notes.js', 'js/goals.js',
  'vendor/supabase.js',
];
// Cached if present; a missing logo or config must not break installation.
const OPTIONAL = [
  'config.js', 'assets/harshita-logo.webp',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png', 'icons/apple-touch-icon.png',
];
const abs = p => new URL(p, self.registration.scope).href;

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await Promise.all(REQUIRED.map(async p => {
      const res = await fetch(new Request(abs(p), { cache: 'reload' }));
      if (!res.ok) throw new Error(`Could not cache ${p} (${res.status})`);
      await cache.put(abs(p), res);
    }));
    await Promise.all(OPTIONAL.map(async p => {
      try { const res = await fetch(new Request(abs(p), { cache: 'reload' })); if (res.ok) await cache.put(abs(p), res); } catch { /* optional */ }
    }));
    // No skipWaiting() here on purpose: the page asks for activation (see message handler).
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key.startsWith('hg-shell-') && key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('message', event => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;          // Supabase etc.: straight to the network, never cached
  if (!url.href.startsWith(self.registration.scope)) return;

  if (req.mode === 'navigate') {
    event.respondWith((async () => (await caches.match(abs('index.html'))) || fetch(req))());
    return;
  }
  if (url.pathname.endsWith('/config.js')) {                 // edits to config should show up without a version bump
    event.respondWith((async () => {
      try {
        const res = await fetch(req);
        if (res.ok) (await caches.open(CACHE)).put(req, res.clone());
        return res;
      } catch { return (await caches.match(req, { ignoreSearch: true })) || Response.error(); }
    })());
    return;
  }
  event.respondWith((async () => (await caches.match(req, { ignoreSearch: true })) || fetch(req))());
});
