// Keeps a complete copy of the app on the iPad so it opens with no connection.
// tools/release.mjs fills in the version and the list of files.
const VERSION = '__VERSION__';
const FILES = [/*__FILES__*/];      // [path, fingerprint]
const CACHE = 'bedside-' + VERSION;

self.addEventListener('install', e => e.waitUntil((async () => {
  const cache = await caches.open(CACHE);
  // Take unchanged files from the copy already here, so an update only downloads what is new.
  const old = new Map();
  for (const k of await caches.keys()) {
    if (!k.startsWith('bedside-') || k === CACHE) continue;
    const from = await caches.open(k), list = await (await from.match('./files.json'))?.json();
    for (const [f, print] of list ?? []) old.set(f + print, from);
  }
  const todo = [...FILES];
  const work = async () => {
    for (let next; (next = todo.pop());) {
      const [f, print] = next;
      const have = await old.get(f + print)?.match(f);
      const res = have ?? await fetch(new Request(f, { cache: 'reload' }));
      if (!res.ok) throw new Error(f);
      await cache.put(f, res);
    }
  };
  await Promise.all([1, 2, 3, 4, 5, 6].map(work));
  await cache.put('./files.json', new Response(JSON.stringify(FILES)));
})()));

self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('bedside-') && k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));

self.addEventListener('message', e => { if (e.data === 'take-over') self.skipWaiting(); });

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(e.request.mode === 'navigate' ? './' : e.request, { ignoreSearch: true });
    return hit ?? fetch(e.request);
  })());
});
