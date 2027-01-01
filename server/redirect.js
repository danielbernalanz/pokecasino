'use strict';
// El casino vive en el VPS. El despliegue de Render solo redirige allí: no carga la base de datos.
const http = require('http');

const TARGET = 'https://pokecasino.duckdns.org';

// Quien tenía la app instalada guarda archivos de Render: este service worker los borra y se da de baja.
const SW = `self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) await caches.delete(k);
  await self.registration.unregister();
  for (const c of await self.clients.matchAll({ type: 'window' })) c.navigate(c.url);
})()));
`;

function handle(req, res) {
  const path = req.url.startsWith('/') ? req.url : '/';
  if (path === '/healthz') return res.writeHead(200, { 'Content-Type': 'text/plain' }).end('ok');
  if (path.split('?')[0] === '/sw.js') return res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' }).end(SW);
  res.writeHead(301, { Location: TARGET + path }).end();
}

function start(port = Number(process.env.PORT) || 3000) {
  const server = http.createServer(handle);
  server.listen(port, '0.0.0.0', () => console.log(`  ↪️  Solo redirección a ${TARGET}`));
  process.on('SIGTERM', () => process.exit(0));
  return server;
}

module.exports = { start, handle, TARGET };
