'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const path = require('node:path');

test('en Render solo redirige, sin tocar la base de datos', async (t) => {
  const port = 39217;
  const p = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'index.js')], {
    env: { ...process.env, RENDER: 'true', PORT: String(port), DATABASE_URL: 'postgres://nadie@127.0.0.1:1/no' },
  });
  t.after(() => p.kill());
  await new Promise((ok, mal) => { p.stdout.once('data', ok); p.once('exit', (c) => mal(new Error('salió ' + c))); });
  const get = (u) => fetch(`http://127.0.0.1:${port}${u}`, { redirect: 'manual' });
  const r = await get('/juegos?x=1');
  assert.strictEqual(r.status, 301);
  assert.strictEqual(r.headers.get('location'), 'https://pokecasino.duckdns.org/juegos?x=1');
  assert.strictEqual((await get('/healthz')).status, 200);
  assert.match(await (await get('/sw.js')).text(), /unregister/);
});
