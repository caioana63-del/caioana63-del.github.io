/* Auditor Pro - cache da interface.
   Login e sincronizacao ainda exigem internet.
   Coloque este arquivo na mesma pasta do index.html. */
const CACHE_PREFIX = "auditor-pro-" + new URL(self.registration.scope).pathname + "-";
const CACHE = CACHE_PREFIX + "v2";
const ARQUIVOS = ["./", "./index.html", "./manifest.json", "./icon-192.png", "./icon-512.png", "./apple-touch-icon.png"];
const CAMINHOS = new Set(ARQUIVOS.map((arquivo) => new URL(arquivo, self.registration.scope).pathname));

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => Promise.all(ARQUIVOS.map((url) => cache.add(url).catch(() => null))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((chaves) => Promise.all(chaves.filter((c) => c.startsWith(CACHE_PREFIX) && c !== CACHE).map((c) => caches.delete(c))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || url.search || !CAMINHOS.has(url.pathname)) return;
  event.respondWith(
    fetch(req).then((resposta) => {
      if (resposta && resposta.ok) {
        const copia = resposta.clone();
        caches.open(CACHE).then((cache) => cache.put(req, copia));
      }
      return resposta;
    }).catch(async () => {
      const cache = await caches.open(CACHE);
      const salvo = await cache.match(req, { ignoreSearch: true });
      if (salvo) return salvo;
      if (req.mode === "navigate") {
        return (await cache.match("./index.html")) || (await cache.match("./")) || Response.error();
      }
      return Response.error();
    })
  );
});
