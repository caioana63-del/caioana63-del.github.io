const prefix = 'auditor-site:' + self.registration.scope + ':';
const version = prefix + '1.7.0-1';
const base = self.registration.scope;
const assets = ['index.html','marca.svg','images/inspecao-porto.jpg','images/vistoria-frota.jpg',
  'images/laudos-campo.jpg','images/painel-gestao.jpg','images/equipe-armazem.jpg'].map(p => new URL(p, base).href);
self.addEventListener('install', event => event.waitUntil((async () => {
  const cache = await caches.open(version);
  await cache.addAll(assets);
  await self.skipWaiting();
})()));
self.addEventListener('activate', event => event.waitUntil((async () => {
  for (const key of await caches.keys()) if (key.startsWith(prefix) && key !== version) await caches.delete(key);
  await self.clients.claim();
})()));
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const path = new URL(request.url);
  const url = path.origin + path.pathname;
  if (request.mode === 'navigate' && (url === base || url === assets[0])) {
    event.respondWith((async () => {
      const cache = await caches.open(version);
      try {
        const response = await fetch(request);
        if (response.ok && !path.search) await cache.put(assets[0], response.clone());
        return response;
      } catch (_) { return await cache.match(assets[0]) || Response.error(); }
    })());
  } else if (!path.search && assets.slice(1).includes(url)) {
    event.respondWith(caches.open(version).then(async cache => await cache.match(url) || fetch(request)));
  }
});