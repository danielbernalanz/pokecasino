'use strict';
// Compensación única de 10 Tickets Gacha (server/fixes.js): jugadores sí, NPC no, y solo se aplica una vez en el arranque.
const os = require('os');
const path = require('path');
const fs = require('fs');
const test = require('node:test');
const assert = require('node:assert');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pokecasino-compensacion-'));

const db = require('../server/db');
const fixes = require('../server/fixes');

const ID = 'compensacion-tickets-2026-12-02';

test('la compensación da 10 Tickets a cada jugador, respeta los que ya tenía y no toca a los NPC', async () => {
  const mk = (id, extra = {}) => ({ id, username: id, isAdmin: false, banned: false, createdAt: Date.now(), coins: 0, dust: 0, xp: 0, level: 1, items: {}, ...extra });
  const a = mk('comp-a');
  const b = mk('comp-b', { items: { ticket: 3 } });
  const npc = mk('comp-npc', { npc: true });
  for (const u of [a, b, npc]) db.data.users[u.id] = u;

  let backups = 0;
  await fixes.run(async () => { backups++; });
  assert.strictEqual(backups, 1, 'copia de seguridad antes de aplicar');
  assert.strictEqual(a.items.ticket, 10);
  assert.strictEqual(b.items.ticket, 13);
  assert.strictEqual(npc.items.ticket, undefined);
  assert.ok(db.data.state.fixes[ID]);
  assert.ok(db.data.adminLog.some((l) => /Compensación: \+10 Tickets Gacha/.test(l.detail)));

  // Un segundo arranque no vuelve a darlos.
  await fixes.run(async () => { backups++; });
  assert.strictEqual(a.items.ticket, 10);
  assert.strictEqual(b.items.ticket, 13);
});

test('el aviso de novedades de la compensación existe y es genérico', () => {
  const log = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'public', 'changelog.json'), 'utf8'));
  const entry = log.find((e) => e.version === '2026.12.02-a');
  assert.ok(entry, 'el aviso sigue en las novedades');
  const text = entry.items.join(' ');
  assert.ok(/10 Tickets Gacha/.test(text));
  assert.ok(!/render|ancho de banda|bandwidth/i.test(text), 'no detalla la causa');
});
