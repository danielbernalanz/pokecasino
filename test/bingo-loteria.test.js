'use strict';
// Bingo Pokémon (server/games/bingo.js) y Lotería Pokémon (server/games/loteria.js): RTP exacto, límites, pagos y que nada se paga dos veces.
const os = require('os');
const path = require('path');
const fs = require('fs');
const test = require('node:test');
const assert = require('node:assert');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pokecasino-bingo-lot-'));

const db = require('../server/db');
const BAL = require('../server/balance');
const bingo = require('../server/games/bingo');
const loteria = require('../server/games/loteria');

let n = 0;
function user(extra = {}) {
  const name = 'bl' + ++n;
  const u = { id: 'id-' + name, username: name, coins: 1e6, dust: 0, buddy: null, items: {}, buffs: {}, games: {}, collection: {}, stats: { wagered: 0, won: 0, pulls: 0, biggestWin: 0 }, daily: {}, voltorb: { level: 1, game: null }, xp: 0, level: 1, createdAt: Date.now() - 5 * 864e5, ...extra };
  db.addUser(u);
  return u;
}

// ---------- Bingo ----------
test('Bingo: RTP exacto (distribución de líneas con 40 bolas) por debajo de la cota declarada y del retorno máximo', () => {
  const dist = bingo.lineDist();
  assert.ok(Math.abs(dist.reduce((s, p) => s + p, 0) - 1) < 1e-9, 'las probabilidades suman 1');
  assert.ok(Math.abs(dist[0] - 0.5544) < 5e-4 && Math.abs(dist[1] - 0.3192) < 5e-4, 'P(0 líneas) ≈ 55,4 %, P(1) ≈ 31,9 %');
  assert.strictEqual(dist[11], 0, '11 líneas es imposible');
  const r = bingo.rtp(dist);
  assert.ok(r > 0.96 && r <= BAL.RTP.bingo + 1e-9, `RTP ${r}`);
  assert.ok(BAL.returnMax('bingo') < 1 - BAL.MARGIN_POLICY + 1e-9, 'deja el margen de la política');
});

test('Bingo: los cartones son de bingo clásico (columnas B-I-N-G-O, sin repetidos, centro gratis) y las líneas se cuentan bien', () => {
  for (let i = 0; i < 200; i++) {
    const card = bingo.makeCard();
    assert.strictEqual(card[12], 0);
    const nums = card.filter((_, k) => k !== 12);
    assert.strictEqual(new Set(nums).size, 24);
    for (let c = 0; c < 5; c++) for (let r = 0; r < 5; r++) {
      const v = card[r * 5 + c];
      if (r * 5 + c !== 12) assert.ok(v > c * 15 && v <= c * 15 + 15, `columna ${c}: ${v}`);
    }
  }
  const card = bingo.makeCard();
  assert.strictEqual(bingo.linesDone(card, new Set()), 0);
  assert.strictEqual(bingo.linesDone(card, new Set([card[0], card[1], card[2], card[3], card[4]])), 1);
  assert.strictEqual(bingo.linesDone(card, new Set(card.filter((_, k) => k !== 12))), 12, 'cartón lleno = 12 líneas');
  assert.strictEqual(bingo.linesDone(card, new Set([card[0], card[6], card[18], card[24]])), 1, 'la diagonal usa el centro libre');
});

test('Bingo: compra, límites, depósito, pago por líneas y devolución al apagar', () => {
  bingo._test.reset();
  const a = user();
  const b = user();
  assert.throws(() => bingo.buy(a, { cards: 1, price: 100 }), /cerrada/);
  bingo._test.newRound();
  assert.strictEqual(bingo._test.round.phase, 'buying');
  assert.throws(() => bingo.buy(a, { cards: 0, price: 100 }), /cartones/);
  assert.throws(() => bingo.buy(a, { cards: 1, price: bingo.PRICE_MAX + 1 }), /como mucho/);
  assert.throws(() => bingo.buy(a, { cards: bingo.MAX_CARDS + 1, price: 10 }), /como mucho/);
  assert.strictEqual(a.coins, 1e6, 'los errores no cobran');

  const res = bingo.buy(a, { cards: 2, price: 100 });
  assert.strictEqual(res.mine.cards.length, 2);
  assert.strictEqual(a.coins, 1e6 - 200);
  assert.strictEqual(db.data.escrow['bingo:' + a.id].amount, 200);
  bingo.buy(a, { cards: 1, price: 50 });
  assert.strictEqual(bingo.myCards(a).stake, 250);
  assert.strictEqual(bingo.myCards(b).cards.length, 0, 'cada jugador solo ve sus cartones');
  bingo.buy(b, { cards: 1, price: 100 });
  assert.strictEqual(bingo.publicState().players.length, 2);
  assert.ok(!JSON.stringify(bingo.publicState()).includes('"card"'), 'el estado público no enseña cartones');

  // Se sortean las bolas: se fijan a mano para que el primer cartón de `a` complete una fila y el de `b` nada.
  bingo._test.startDraw();
  const round = bingo._test.round;
  assert.strictEqual(round.phase, 'drawing');
  assert.strictEqual(round.balls.length, bingo.DRAWN);
  assert.strictEqual(new Set(round.balls).size, bingo.DRAWN);
  const [c1, c2, c3] = round.players[a.id].cards;
  const cb = round.players[b.id].cards[0];
  const fila = new Set([c1.card[0], c1.card[1], c1.card[2], c1.card[3], c1.card[4]]);
  const others = Array.from({ length: 75 }, (_, i) => i + 1).filter((x) => !cb.card.includes(x) && !fila.has(x) && !c2.card.includes(x) && !c3.card.includes(x));
  round.balls = [...fila, ...others.slice(0, bingo.DRAWN - fila.size)];
  const drawn = new Set(round.balls);
  const expected = [c1, c2, c3].reduce((s, c) => s + bingo.prizeFor(bingo.linesDone(c.card, drawn), c.price), 0);
  assert.ok(bingo.linesDone(c1.card, drawn) >= 1);
  const coinsBefore = a.coins;
  bingo._test.settle();
  assert.strictEqual(a.coins, coinsBefore + expected, 'paga exactamente el premio de cada cartón');
  assert.strictEqual(db.data.escrow['bingo:' + a.id], undefined, 'el depósito se libera');
  assert.strictEqual(b.coins, 1e6 - 100 + bingo.prizeFor(bingo.linesDone(cb.card, drawn), 100));
  assert.strictEqual(bingo._test.round.phase, 'results');
  assert.ok(bingo._test.round.summary.length === 2);
  bingo._test.reset();

  // Apagado a mitad de ronda: se devuelve todo y el depósito desaparece.
  const c = user();
  bingo._test.newRound();
  bingo.buy(c, { cards: 3, price: 100 });
  assert.strictEqual(c.coins, 1e6 - 300);
  bingo.refundAll();
  assert.strictEqual(c.coins, 1e6);
  assert.strictEqual(db.data.escrow['bingo:' + c.id], undefined);
  bingo._test.reset();
});

// ---------- Lotería ----------
test('Lotería: RTP exacto de los 10.000 boletos y cifras coincidentes desde el final', () => {
  assert.ok(Math.abs(loteria.rtp() - 0.97) < 1e-9, `${loteria.rtp()}`);
  assert.ok(loteria.rtp() <= BAL.RTP.loteria + 1e-9);
  assert.ok(Math.abs(loteria.PROB.reduce((s, p) => s + p, 0) - 1) < 1e-12);
  assert.strictEqual(loteria.matchDigits('1234', '9999'), 0);
  assert.strictEqual(loteria.matchDigits('1234', '0004'), 1);
  assert.strictEqual(loteria.matchDigits('1234', '0034'), 2);
  assert.strictEqual(loteria.matchDigits('1234', '9234'), 3);
  assert.strictEqual(loteria.matchDigits('1234', '1234'), 4);
  assert.strictEqual(loteria.matchDigits('1234', '1200'), 0, 'solo cuentan las cifras finales contiguas');
  assert.ok(BAL.returnMax('loteria') < 1 - BAL.MARGIN_POLICY + 1e-9);
});

test('Lotería: compra con límites, el sorteo paga por cifras una sola vez y no se adelanta el número', () => {
  const u = user();
  assert.throws(() => loteria.buy(u, { count: 0, price: 10 }), /boletos/);
  assert.throws(() => loteria.buy(u, { count: 1, price: loteria.PRICE_MAX + 1 }), /como mucho/);
  assert.throws(() => loteria.buy(u, { count: 1, price: 10, numbers: ['12'] }), /4 cifras/);
  assert.throws(() => loteria.buy(u, { count: loteria.MAX_TICKETS + 1, price: 10 }), /como mucho/);
  assert.strictEqual(u.coins, 1e6, 'los errores no cobran');

  const id = loteria.currentId();
  const winning = loteria.numberFor(id); // en la prueba sí podemos conocerlo (semilla local); el cliente no
  const view = loteria.buy(u, { count: 3, price: 100, numbers: [winning, winning.slice(0, 3) + String((Number(winning[3]) + 1) % 10), '0000'] });
  assert.strictEqual(u.coins, 1e6 - 300);
  assert.strictEqual(view.mine.length, 3);
  assert.strictEqual(view.id, id);
  assert.notStrictEqual(view.last.id, id, 'el sorteo en venta no es el último celebrado');
  loteria.buy(u, { count: loteria.MAX_TICKETS - 3, price: 10 });
  assert.throws(() => loteria.buy(u, { count: 1, price: 10 }), /como mucho/, 'tope de boletos por sorteo');

  assert.strictEqual(loteria.settleDue(loteria.drawAt(id) - 1), 0, 'antes de la hora no se liquida nada');
  const before = u.coins;
  const at = loteria.drawAt(id) + 1000;
  const tickets = db.data.loteria.tickets[id][u.id];
  assert.strictEqual(loteria.prizeMult(tickets[0].n, winning), 700, 'el primer boleto acierta las 4 cifras');
  const expected = tickets.reduce((sum, t) => sum + Math.floor(t.p * loteria.prizeMult(t.n, winning)), 0);
  assert.ok(expected >= 70000);
  assert.strictEqual(loteria.settleDue(at), 1);
  assert.strictEqual(u.coins - before, expected, 'paga cada boleto según sus cifras');
  assert.strictEqual(u.lotHist[0].id, id);
  assert.strictEqual(u.lotHist[0].number, winning);
  assert.strictEqual(loteria.settleDue(at), 0, 'no se paga dos veces');
  assert.strictEqual(db.data.loteria.tickets[id], undefined);
  const v2 = loteria.view(u, at);
  assert.strictEqual(v2.last.id, id, 'tras la hora el sorteo pasa a ser el último');
  assert.strictEqual(v2.last.number, winning);
  assert.notStrictEqual(v2.id, id, 'los boletos nuevos entran al sorteo siguiente');
});

test('Lotería y Bingo: los NPC no juegan', () => {
  const npc = user({ npc: true });
  assert.throws(() => loteria.buy(npc, { count: 1, price: 10 }), /NPC/);
  bingo._test.reset();
  bingo._test.newRound();
  assert.throws(() => bingo.buy(npc, { cards: 1, price: 10 }), /NPC/);
  bingo._test.reset();
});
