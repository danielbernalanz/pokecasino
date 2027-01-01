'use strict';
const os = require('os');
const path = require('path');
const fs = require('fs');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pokecasino-cometa-'));
delete process.env.DATABASE_URL;
const test = require('node:test');
const assert = require('node:assert');
const db = require('../server/db');
const cometa = require('../server/cometa');
const items = require('../server/items');
const progress = require('../server/progress');

const IN = cometa.START + 3600e3; // siempre dentro de la ventana, sin depender de la fecha real
const user = (o = {}) => ({ id: o.name || 'u', username: o.name || 'u', coins: 0, items: {}, progress: { titles: [], counters: {} }, ...o });
const complete = (u) => {
  const ev = [['daily', {}, 1], ['play', {}, 12], ['pull', {}, 3], ['battle_win', {}, 3], ['quiz_correct', {}, 3], ['play', { game: 'bingo' }, 2], ['play', { game: 'loteria' }, 1], ['item_use', {}, 3], ['buddy', {}, 3]];
  for (const [e, d, n] of ev) for (let i = 0; i < n; i++) cometa.onEvent(u, e, d, IN);
  for (const g of ['slots', 'plinko', 'mines', 'crash', 'roulette']) cometa.onEvent(u, 'win', { game: g }, IN);
};

test('cometa: ventana de fechas y NPC no cuentan', () => {
  const u = user();
  cometa.onEvent(u, 'daily', {}, cometa.START - 1);
  cometa.onEvent(u, 'daily', {}, cometa.END);
  assert.strictEqual(u.cometa, undefined);
  cometa.onEvent(user({ npc: true }), 'daily', {}, IN);
  cometa.onEvent(u, 'daily', {}, IN);
  assert.ok(u.cometa.ok.brindis);
});

test('cometa: reyes cuenta juegos distintos y los hitos pagan una sola vez', () => {
  const u = user();
  for (let i = 0; i < 5; i++) cometa.onEvent(u, 'win', { game: 'slots' }, IN);
  assert.strictEqual(u.cometa.p.reyes, 1);
  complete(u);
  assert.strictEqual(Object.keys(u.cometa.ok).length, 11);
  assert.strictEqual(u.coins, 3000); // 1.000 (6) + 2.000 (9)
  assert.strictEqual(u.items.ticket, 5);
  assert.ok(u.items['back-cometa'] && u.items['frame-cometa']);
  assert.ok(u.progress.titles.includes('cometa-vigia'));
  complete(u);
  assert.strictEqual(u.coins, 3000, 'no se repite');
});

test('cometa: despertar exige 11/11, un deseo válido y solo funciona una vez (también tras el fin)', () => {
  const u = user();
  assert.throws(() => cometa.despertar(u, { deseo: 'amistad' }, IN), /faltan/);
  complete(u);
  for (const bad of [undefined, 'x', '__proto__', 'toString', 5]) assert.throws(() => cometa.despertar(u, { deseo: bad }, IN), /deseos/);
  assert.throws(() => cometa.despertar(user({ npc: true }), { deseo: 'amistad' }), /No disponible/);
  const r = cometa.despertar(u, { deseo: 'fortuna' }, cometa.END + 1e9);
  assert.strictEqual(r.deseo, 'fortuna');
  assert.strictEqual(u.coins, 6000);
  assert.strictEqual(u.items.ticket, 15);
  assert.ok(u.progress.titles.includes('cometa-fortuna') && progress.titleText('cometa-fortuna'));
  assert.throws(() => cometa.despertar(u, { deseo: 'amistad' }), /ya concedió/);
  assert.strictEqual(u.coins, 6000);
  assert.deepStrictEqual(cometa.badge(u), { n: 12, deseo: 'fortuna' });
});

test('cometa: cosméticos exclusivos, intransferibles y sin huevos; el estado sobrevive a guardar', () => {
  for (const id of ['frame-cometa', 'back-cometa']) {
    assert.ok(items.ITEMS[id].key && items.ITEMS[id].event && items.ITEMS[id].cosmetic);
  }
  const u = user();
  complete(u);
  const copy = JSON.parse(JSON.stringify(u));
  cometa.onEvent(copy, 'daily', {}, IN);
  assert.strictEqual(copy.coins, 3000);
  assert.strictEqual(cometa.mini(copy, IN).ok.length, 11);
  assert.strictEqual(cometa.mini(user(), cometa.END + 1), null);
  assert.ok(db.data);
});
