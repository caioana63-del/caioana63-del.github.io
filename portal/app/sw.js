const PREFIX = 'auditor-campo:' + self.registration.scope + ':';
const CACHE = PREFIX + 'ad938cc34bf014';
const caminhos = ['index.html', 'campo-offline.js', 'vendor/supabase.js', 'vendor/591.supabase.js',
  'vendor/html2pdf.bundle.min.js', 'manifest.json', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png'];
const recursos = caminhos.map(nome => new URL(nome, self.registration.scope).href);
const shell = recursos[0];

self.addEventListener('install', evento => evento.waitUntil((async () => {
  const cache = await caches.open(CACHE);
  try {
    await Promise.all(recursos.map(async url => {
      const resposta = await fetch(url, { cache: 'reload', credentials: 'omit' });
      if (!resposta.ok || (url !== shell && /text\/html/i.test(resposta.headers.get('content-type') || ''))) throw new Error('Recurso offline indisponível');
      await cache.put(url, resposta);
    }));
    await self.skipWaiting();
  } catch (erro) { await caches.delete(CACHE); throw erro; }
})()));
self.addEventListener('activate', evento => evento.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith(PREFIX) && k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));

// Only public runtime assets belong in Cache Storage. Auth, API and report requests never do.
self.addEventListener('fetch', evento => {
  const req = evento.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const caminho = url.origin + url.pathname;
  const navegacao = req.mode === 'navigate' && (caminho === shell || caminho === self.registration.scope);
  if (!navegacao && (url.search || !recursos.includes(caminho))) return;
  evento.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const salvo = await cache.match(navegacao ? shell : caminho);
    return salvo || fetch(req);
  })());
});
self.addEventListener('push', evento => {
  let msg = {};
  try { msg = evento.data.json(); } catch (_) { /* A payload is optional. */ }
  evento.waitUntil(self.registration.showNotification(msg.title || 'Auditor Pró', {
    body: msg.body || 'Você recebeu um aviso da agenda.', lang: 'pt-BR',
    icon: new URL('icon-192.png', self.registration.scope).href, tag: msg.tag || 'auditor-agenda',
  }));
});
self.addEventListener('notificationclick', evento => {
  evento.notification.close();
  evento.waitUntil((async () => {
    const janelas = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const app = janelas.find(c => c.url.startsWith(self.registration.scope));
    return app ? app.focus() : self.clients.openWindow(shell);
  })());
});