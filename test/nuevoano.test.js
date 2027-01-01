'use strict';
const os = require('os');
const path = require('path');
const fs = require('fs');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pokecasino-nuevoano-'));
delete process.env.DATABASE_URL;
const test = require('node:test');
const assert = require('node:assert');
const db = require('../server/db');
const { FIXES } = require('../server/fixes');
const events = require('../server/events');

test('Año Nuevo: evento temporal con variocolor ×2 y Mercado sin impuesto, que caduca solo', () => {
  db.data.state.events = {};
  const fix = FIXES.find((f) => f.id === 'nuevoano-2027');
  const until = Date.parse('2027-01-06T23:00:00Z');
  if (until > Date.now()) {
    fix.apply();
    assert.strictEqual(db.data.state.events.nuevoano, until);
    assert.ok(events.has('nuevoano') && events.has('shiny') && events.has('market'));
    assert.ok(!events.has('missions') && !events.has('duels'), 'no regala monedas de misiones');
  }
  db.data.state.events = { nuevoano: Date.now() - 1 };
  assert.ok(!events.has('nuevoano') && !events.has('shiny'));
});
