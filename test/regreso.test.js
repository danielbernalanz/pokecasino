'use strict';
const os = require('os');
const path = require('path');
const fs = require('fs');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pokecasino-regreso-'));
delete process.env.DATABASE_URL;
const test = require('node:test');
const assert = require('node:assert');
const db = require('../server/db');
const { FIXES } = require('../server/fixes');
const events = require('../server/events');

test('regreso: 2 huevos a cada jugador, no a los NPC, y una semana de evento', () => {
  db.data.users = {
    ana: { username: 'ana', items: { 'mystery-egg': 1 } },
    bot: { username: 'bot', npc: true, items: {} },
    luis: { username: 'luis' },
  };
  db.data.state.events = {};
  const fix = FIXES.find((f) => f.id === 'regreso-2026-12-10');
  fix.apply();
  assert.strictEqual(db.data.users.ana.items['mystery-egg'], 3);
  assert.strictEqual(db.data.users.luis.items['mystery-egg'], 2);
  assert.strictEqual(db.data.users.bot.items['mystery-egg'], undefined);
  assert.ok(db.data.state.events.regreso > Date.now() + 6 * 864e5);
  assert.ok(events.has('regreso'));
  assert.ok(events.has('missions'));
  assert.ok(events.has('duels'));
});
