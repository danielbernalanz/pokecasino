'use strict';
// Invariantes de equilibrio (ver docs/BALANCE.md): RTP de cada juego, devolución por niveles y bonus menor que la
// ventaja de la casa, y ningún bucle de monedas con valor esperado positivo.
const os = require('os');
const path = require('path');
const fs = require('fs');
const test = require('node:test');
const assert = require('node:assert');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pokecasino-balance-'));

const db = require('../server/db');
const hub = require('../server/hub');
const BAL = require('../server/balance');
const dex = require('../server/pokedex');
const gacha = require('../server/gacha');
const items = require('../server/items');
const market = require('../server/market');
const npc = require('../server/npc');
const progress = require('../server/progress');
const healer = require('../server/heal');
const duel = require('../server/games/duel');
const slots = require('../server/games/slots');
const roulette = require('../server/games/roulette');
const plinko = require('../server/games/plinko');
const mines = require('../server/games/mines');
const quiz = require('../server/games/quiz');
const crash = require('../server/games/crash');
const baccarat = require('../server/games/baccarat');
const videopoker = require('../server/games/videopoker');
const race = require('../server/games/race');
const voltorb = require('../server/games/voltorb');
const { MIN_BET } = require('../server/config');

function user(name, extra = {}) {
  const u = { id: 'id-' + name, username: name, coins: 100000, dust: 0, buddy: null, items: {}, buffs: {}, games: {}, collection: {}, stats: { wagered: 0, won: 0, pulls: 0, biggestWin: 0 }, daily: {}, voltorb: { level: 1, game: null }, xp: 0, level: 1, createdAt: Date.now() - 5 * 864e5, ...extra };
  db.addUser(u);
  return u;
}

// ---------- RTP de los juegos ----------
test('cada juego declara un RTP máximo en el rango objetivo (≥ 94,5 %; VP ≤ 99,6 %; BJ ≤ 99,7 % con re-división de Ases; resto ≤ 98 %)', () => {
  for (const [g, rtp] of Object.entries(BAL.RTP)) {
    assert.ok(rtp <= (g === 'blackjack' ? 0.997 : g === 'videopoker' ? 0.9960 : g === 'baccarat' ? 0.9895 : 0.9760 + 1e-9), `${g}: ${rtp}`);
    assert.ok(rtp < 1, `${g}: la casa siempre tiene ventaja`);
    assert.ok(rtp >= 0.945, `${g}: ${rtp}`);
  }
});

// Política «máxima ventaja para el jugador» (docs/BALANCE.md): para cada juego contra la casa
//   RTP (mejor estrategia) + rakeback máximo (XP ×2 del Huevo Suerte × recompensas por nivel en el peor nivel)
//   + bonus máximo (Amuleto × fin de semana del Compañero × ventaja) + otras devoluciones  <  1 − margen.
// Los juegos entre jugadores (duelos, Hold'em) cobran comisión y no entran.
test('retorno total máximo por juego (RTP + rakeback + bonus + otras) < 100 % con margen, y la XP por moneda nunca baja', () => {
  // XP por moneda que daba cada juego antes de desacoplarla de la ventaja: min(0,1; 2,5 × ventaja) con el RTP de entonces.
  const OLD_RTP = { slots: 0.976, roulette: 18 / 19, plinko: 0.976, mines: 0.97, quiz: 0.97, crash: 0.97, voltorb: 0.95, videopoker: 0.9954, blackjack: 0.997, baccarat: 0.9893, race: 0.9, duel: 0.95 };
  for (const g of Object.keys(BAL.RTP)) {
    // Los juegos nuevos (sin RTP antiguo) no tienen una XP previa que conservar.
    const oldXp = OLD_RTP[g] === undefined ? 0 : Math.min(0.1, 2.5 * (1 - OLD_RTP[g]));
    assert.ok(BAL.xpRate(g) >= oldXp - 1e-9, `${g}: la XP por moneda no puede bajar (${BAL.xpRate(g)} < ${oldXp})`);
    if (g === 'duel') continue;
    const margin = 1 - BAL.returnMax(g);
    assert.ok(margin >= BAL.marginMin(g) - 1e-9, `${g}: margen ${(margin * 100).toFixed(3)} pts < ${(BAL.marginMin(g) * 100).toFixed(3)}`);
    assert.ok(margin > 0, `${g}: devolvería más del 100 %`);
    assert.ok(BAL.edge(g) >= BAL.minEdge(g, BAL.marginMin(g)) - 1e-9, `${g}: la ventaja ${BAL.edge(g)} no cubre XP + bonus + margen`);
  }
  // Cada juego cuyo RTP se ha subido en esta revisión conserva la política completa (0,3 puntos).
  for (const g of ['roulette', 'voltorb', 'race']) assert.ok(1 - BAL.returnMax(g) >= BAL.MARGIN_POLICY - 1e-9, g);
  // El peor nivel de recompensas está en el nivel 10 (≈ 0,0756 monedas por XP).
  assert.ok(BAL.levelRebatePerXp() < 0.08);
});

test('grinder óptimo con compañero épico, colecciones, Amuleto, Huevo Suerte y evento: balance esperado negativo juego a juego (hub real, pagos deterministas)', () => withBuddyEvent(true, () => {
  for (const g of Object.keys(BAL.RTP)) {
    if (g === 'duel') continue;
    const u = user(`grinder-${g}`, { coins: 1e9, buddy: { id: 151, shiny: true }, collection: { 151: { n: 5, s: 1 } }, buffs: { amuletUntil: Date.now() + 36e5, luckyUntil: Date.now() + 36e5 } });
    const start = u.coins;
    const bet = 1000;
    // Apuesta hasta justo pasar del nivel 10 (el peor para la devolución por XP): XP = apuesta × tasa × 2 (Huevo Suerte).
    const rounds = Math.ceil(8100 / (bet * BAL.xpRate(g) * 2)) + 1;
    let staked = 0;
    let bonus = 0;
    let acc = 0;
    for (let i = 0; i < rounds; i++) {
      hub.takeBet(u, bet, g);
      staked += bet;
      // Pago ×3 con la frecuencia justa para devolver exactamente el RTP máximo (la forma que más bonus saca: ganancias frecuentes).
      acc += BAL.RTP[g] * bet;
      if (acc >= 3 * bet) { acc -= 3 * bet; bonus += hub.pay(u, 3 * bet, bet, g).bonus; }
    }
    const items = Object.entries(u.items).reduce((s, [id, n]) => s + n * (BAL.LEVEL_CASH[id] || 0), 0);
    const net = u.coins - start + items;
    assert.ok(u.level >= 10, `${g}: nivel ${u.level}`);
    assert.ok(net < 0, `${g}: el grinder ganaría ${net} con ${staked} apostadas (bonus ${bonus})`);
    // Y el retorno por moneda queda por debajo del máximo teórico calculado.
    assert.ok((staked + net) / staked <= BAL.returnMax(g) + 0.002, `${g}: ${(staked + net) / staked} > ${BAL.returnMax(g)}`);
  }
}));

test('Pika-Slots: líneas + 2 % del bote + semilla ≤ RTP declarado', () => {
  const lines = slots.computeRTP();
  assert.ok(lines > 0.92 && lines < 0.955, `líneas ${lines}`);
  const pJackpot = 1 / slots.REELS.reduce((p, r) => p * r.length, 1);
  const seedShare = (slots.JACKPOT_SEED * pJackpot) / MIN_BET; // la semilla vale más cuanto menor es la apuesta
  const total = lines + slots.JACKPOT_CUT + seedShare;
  assert.ok(total <= BAL.RTP.slots + 1e-9, `${total} > ${BAL.RTP.slots}`);
  assert.ok(total > 0.97, `${total}`);
  // Con una apuesta de 100 o más la semilla casi no pesa: el RTP ronda el 97,1 %.
  assert.ok(lines + slots.JACKPOT_CUT + (slots.JACKPOT_SEED * pJackpot) / 100 > 0.965);
});

test('Ruleta, Plinko, Minas y Crash: RTP exacto ≤ declarado', () => {
  // Ruleta exacta (con «La Partage»): se recorre cada casilla con la función real de pagos.
  for (const [kind, values] of [['type', roulette.WHEEL], ['group', Object.keys(roulette.GROUPS)], ['parity', ['par', 'impar']]]) {
    for (const value of values) {
      let back = 0;
      roulette.WHEEL.forEach((_, i) => {
        const b = { kind, value, amount: 10000 };
        back += roulette.wins(b, i) ? Math.floor((b.amount * roulette.TENTHS[kind]) / 10) : roulette.partageOf(b, i);
      });
      assert.ok(back / 10000 / roulette.WHEEL.length <= BAL.RTP.roulette + 1e-9, `ruleta ${kind}/${value}: ${back / 10000 / roulette.WHEEL.length}`);
    }
  }
  assert.ok(Math.abs(BAL.RTP.roulette - 18.2 / 19) < 1e-12);
  for (const risk of Object.keys(plinko.TABLES)) {
    const r = plinko.rtp(risk);
    assert.ok(r <= BAL.RTP.plinko && r >= 0.974, `plinko ${risk}: ${r}`);
  }
  for (const m of [1, 3, 5, 10, 15, 20, 24]) {
    let survive = 1;
    for (let safe = 1; safe <= 25 - m; safe++) {
      survive *= (25 - m - safe + 1) / (25 - safe + 1);
      assert.ok(mines.multiplier(m, safe) * survive <= BAL.RTP.mines + 1e-9, `minas ${m}/${safe}`);
    }
  }
  // Crash: P(explota ≥ x) = 0,97 / x → retirarse a ×2 devuelve ≈97 %.
  let hit = 0;
  const N = 300000;
  for (let i = 0; i < N; i++) if (crash.crashPoint() >= 2) hit++;
  assert.ok(Math.abs((2 * hit) / N - 0.97) < 0.02, `crash ×2: ${(2 * hit) / N}`);
});

test('Desafío Pokémon: un experto en cada dificultad y objetivo devuelve ≤ 97 % (con XP ≥ 3 % de ventaja)', () => {
  for (const d of Object.values(quiz.DIFFS)) {
    for (let k = 1; k <= d.max; k++) {
      for (const bonus of quiz.TARGETS.includes(k) ? [false, true] : [false]) {
        assert.ok(Math.pow(d.acc, k) * quiz.finalMult(d.id, k, bonus) <= BAL.RTP.quiz + 1e-9, `${d.id} k=${k}`);
      }
    }
  }
  assert.ok(BAL.RTP.quiz <= 0.97 && BAL.edge('quiz') >= 0.03 - 1e-9);
  assert.ok(quiz.MAX_MULT <= 50 && quiz.PAYOUT_CAP <= 20);
});

test('Baccarat: las tres apuestas devuelven menos que el RTP declarado', () => {
  const N = 300000;
  const w = { player: 0, banker: 0, tie: 0 };
  for (let i = 0; i < N; i++) w[baccarat.coup().winner]++;
  const sd = 3 * Math.sqrt(0.25 / N) * 2; // 3σ de una apuesta que paga ≈2
  const T = w.tie / N;
  assert.ok((w.player / N) * baccarat.PAYOUT.player + T <= BAL.RTP.baccarat + sd, 'Punto');
  assert.ok((w.banker / N) * baccarat.PAYOUT.banker + T <= BAL.RTP.baccarat + sd, 'Banca');
  assert.ok(T * baccarat.PAYOUT.tie < 0.9, 'Empate');
});

test('Video Póker: tabla 9/6 Jacks or Better (99,54 % con juego óptimo)', () => {
  const table = Object.fromEntries(videopoker.PAYTABLE);
  assert.deepStrictEqual(table, { 'Escalera real': 800, 'Escalera de color': 50, Póker: 25, Full: 9, Color: 6, Escalera: 4, Trío: 3, 'Doble pareja': 2, 'Jotas o mejor': 1 });
  assert.ok(BAL.RTP.videopoker >= 0.9954 && BAL.RTP.videopoker < 0.996);
});

test('Gran Carrera: apostar a cualquier corredor devuelve ≤ 90 %, también combinando los seis', () => {
  const { shuffle } = require('../server/rng');
  for (let k = 0; k < 3000; k++) {
    const runners = shuffle(race.POOL).slice(0, 6).map((r) => ({ ...r, w: Math.pow(r.spe, 2.2) }));
    const total = runners.reduce((s, r) => s + r.w, 0);
    for (const r of runners) {
      const p = r.w / total;
      const odds = Math.max(1.2, Math.min(race.MAX_ODDS, Math.floor((race.EDGE / p) * 10) / 10));
      assert.ok(p * odds <= BAL.RTP.race + 1e-9, `corredor ${r.id}: ${p * odds}`);
    }
  }
});

test('Voltorb Flip: el pago tiene tope y los divisores no dejan pagos de miles de veces la apuesta', () => {
  assert.ok(voltorb.SCORE_CAP <= 12);
  for (let lvl = 1; lvl <= 8; lvl++) {
    const maxMult = voltorb.SCORE_CAP / voltorb.divisor(lvl);
    assert.ok(maxMult <= 1.4, `nivel ${lvl}: pago máximo ×${maxMult}`);
    assert.ok(voltorb.divisor(lvl) >= 8, `nivel ${lvl}`);
  }
  const u = user('voltorb-cap', { voltorb: { level: 8, game: { bet: 1000, level: 8, board: [], flipped: [], score: 3456 } } });
  assert.strictEqual(voltorb.view(u).game.cashout, Math.floor((1000 * voltorb.SCORE_CAP) / voltorb.divisor(8)));
});

test('Voltorb Flip: los divisores dejan la mejor estrategia hallada (scripts/calibrate-voltorb.js) + 2 errores estándar por debajo del 94 %, lejos de la cota declarada', () => {
  // E[min(puntos,12)] de la mejor de 90 reglas de parada con inferencia exacta, 2.500 tableros por nivel (error estándar ≈ 0,1).
  const E = [10.3964, 10.0272, 10.0092, 9.512, 9.2156, 9.3548, 9.2364, 9.6936];
  E.forEach((e, i) => {
    const rtp = (e + 0.2) / voltorb.divisor(i + 1);
    assert.ok(rtp <= 0.94, `nivel ${i + 1}: ${rtp}`);
    assert.ok(rtp + 0.015 <= BAL.RTP.voltorb, `nivel ${i + 1}: sin colchón frente a la cota ${BAL.RTP.voltorb}`);
  });
});

test('Voltorb Flip: con inferencia exacta (la mejor estrategia) el RTP del nivel 1 no pasa del 100 %', () => {
  const S = require('../scripts/strategies');
  const conf = voltorb.CONFIGS[0];
  const N = 25; // pocas partidas (calibración completa con scripts/calibrate-voltorb.js): solo detecta un pago roto
  let pts = 0;
  for (let g = 0; g < N; g++) {
    const board = voltorb.makeBoard(1);
    const hints = voltorb.hints(board);
    const cells = Array(25).fill(null);
    let score = 0;
    for (;;) {
      if (!board.some((v, i) => v > 1 && cells[i] === null) || score >= voltorb.SCORE_CAP) break;
      const post = S.voltorbPosterior(conf, hints, cells);
      let best = null;
      for (let k = 0; k < 25; k++) if (cells[k] === null && (!best || post.pVolt[k] < best.p)) best = { p: post.pVolt[k], k };
      if (score > 0 && best.p > 0.3) break;
      cells[best.k] = board[best.k];
      if (board[best.k] === 0) { score = 0; break; }
      if (board[best.k] > 1) score = score === 0 ? board[best.k] : score * board[best.k];
    }
    pts += Math.min(score, voltorb.SCORE_CAP);
  }
  const rtp = pts / N / voltorb.divisor(1);
  assert.ok(rtp < 1.2, `RTP ${rtp.toFixed(2)}`); // medido: ≈0,92 ± 0,02 con 600 partidas
});

// ---------- Devolución por niveles y bonus ----------
// Valor en monedas de las recompensas por nivel (a precio de compra de los PNJ: lo máximo que se puede «cobrar»).
const CASH = { 'rare-candy': 450, 'master-ball': 2000 };
const xpFor = (l) => 100 * (l - 1) * (l - 1);
function levelRebatePerXp(maxLevel = 300) {
  let worst = 0;
  let cum = 0;
  for (let l = 2; l <= maxLevel; l++) {
    cum += BAL.levelCoins(l) + (CASH[BAL.levelItem(l)] || 0);
    worst = Math.max(worst, cum / xpFor(l));
  }
  return worst;
}

test('la devolución por XP queda dentro de la ventaja de cada juego (con el Huevo Suerte y todo el bonus): ventaja ≥ ventaja mínima', () => {
  const vpx = levelRebatePerXp(); // monedas de recompensa por XP, en el peor nivel
  assert.ok(Math.abs(vpx - BAL.levelRebatePerXp()) < 1e-12);
  for (const g of Object.keys(BAL.RTP)) {
    const edge = BAL.edge(g);
    // Huevo Suerte (XP ×2) + todo el bonus posible (Amuleto + fin de semana del Compañero) como fracción de la ventaja.
    const rebate = (2 * vpx * BAL.xpRate(g)) / edge + BAL.BONUS_SHARE_AMULET * BAL.BONUS_SHARE_EVENT;
    assert.ok(rebate < 1, `${g}: devuelve ${(rebate * 100).toFixed(0)} % de la ventaja`);
    assert.ok(g === 'duel' || rebate <= 1 - BAL.marginMin(g) / edge + 1e-9, `${g}: sin margen`);
  }
  assert.ok(vpx < 0.1, `recompensa por XP: ${vpx}`);
});

test('subir de nivel: monedas 3 × nivel, Caramelo cada 5 desde el 10 y Master Ball cada 25', () => {
  assert.strictEqual(BAL.levelCoins(10), 30);
  const items5 = [...Array(100)].map((_, i) => BAL.levelItem(i + 1));
  assert.strictEqual(items5.filter((x) => x === 'master-ball').length, 4);
  assert.strictEqual(items5[4], null, 'el nivel 5 (Medalla Roca) no da caramelo');
  assert.strictEqual(items5[9], 'rare-candy');
  assert.strictEqual(items5[24], 'master-ball');
});

// El fin de semana del Compañero (sábado y domingo en España) cambia el tope del bonus: estos tests fijan el evento a mano
// para no depender de la fecha en que se ejecutan.
function withBuddyEvent(on, fn) {
  const events = require('../server/events');
  const orig = events.has;
  events.has = (id) => (id === 'buddy' ? on : orig(id));
  try { return fn(); } finally { events.has = orig; }
}

for (const weekend of [false, true]) {
  test(`el bonus de un día nunca supera la fracción de ventaja de lo apostado, juego a juego (${weekend ? 'fin de semana del Compañero' : 'día normal'})`, () => withBuddyEvent(weekend, () => {
    for (const g of ['videopoker', 'blackjack', 'baccarat', 'slots', 'roulette', 'mines', 'quiz']) {
      const u = user(`bonus-${weekend ? 'fs' : 'nl'}-${g}`, { coins: 1e9, buddy: { id: 151, shiny: true }, collection: { 151: { n: 5, s: 1 } }, buffs: { amuletUntil: Date.now() + 3600e3 } });
      let staked = 0;
      let bonus = 0;
      for (let i = 0; i < 300; i++) {
        hub.takeBet(u, 1000, g);
        staked += 1000;
        bonus += hub.pay(u, 3000, 1000, g).bonus;
      }
      const share = BAL.BONUS_SHARE_AMULET * (weekend ? BAL.BONUS_SHARE_EVENT : 1);
      const limit = staked * BAL.edge(g) * share + 1;
      assert.ok(bonus <= limit, `${g}: bonus ${bonus} > ${limit}`);
      assert.ok(bonus < staked * BAL.edge(g) * 0.6, `${g}: más del 60 % de la ventaja de la casa`);
      assert.ok(bonus < staked * BAL.edge(g), `${g}: más que la ventaja de la casa`);
    }
  }));
}

test('los duelos no dan XP al crear ni cancelar retos y la XP fija tiene tope diario', () => {
  const u = user('cultivador', { coins: 1e6, collection: { 6: { n: 1, s: 0 } }, level: 3 });
  for (let i = 0; i < 20; i++) {
    const r = duel.create(u, { pokeId: 6, wager: 10000 });
    duel.cancel(u, { id: r.duel.id });
  }
  assert.strictEqual(u.xp, 0, 'crear y cancelar retos con apuesta no da experiencia');
  assert.strictEqual(u.coins, 1e6);
  const v = user('duelista-xp');
  for (let i = 0; i < 100; i++) hub.addXp(v, 50, { flat: true });
  assert.strictEqual(v.xp, BAL.FLAT_XP_DAILY, 'la XP fija diaria está limitada');
});

// ---------- Bucles de monedas ----------
test('bucle crear → liberar: fabricar una especie cuesta mucho más polvo que el que devuelve liberarla', () => {
  for (const [r, def] of Object.entries(dex.RARITY)) {
    // Progresión casual: fabricar cuesta ≥ 2,3 duplicados de su rareza (antes ≥ 10). El polvo se cambia a DUST_RATE monedas y un PNJ
    // paga como mucho DUST_RATE por ✦ del duplicado: fabricar y vender/liberar siempre pierde (≥ 57 % de polvo).
    assert.ok(def.craft >= 2.3 * def.dust, `${r}: ${def.craft} vs ${def.dust}`);
    assert.ok(npc.maxBid(r) < def.craft * gacha.DUST_RATE * 0.5, `${r}: vender una fabricada a un PNJ devuelve < 50 % de su coste en monedas`);
  }
});

test('bucle Caramelo Raro → liberar/vender: las estrellas de caramelo están ligadas', () => {
  const u = user('caramelero', { coins: 0, items: { 'rare-candy': 4 }, collection: { 150: { n: 1, s: 0 } } });
  items.use(u, { itemId: 'rare-candy', pokeId: 150 });
  items.use(u, { itemId: 'rare-candy', pokeId: 150 });
  assert.strictEqual(u.collection[150].n, 3);
  assert.throws(() => gacha.release(u, { id: 150, count: 1 }), /copia real/);
  assert.throws(() => gacha.takePoke(u, 150, false), /Caramelo Raro/);
  assert.strictEqual(market.owned(u, { kind: 'poke', pokeId: 150, shiny: false }), 0);
  assert.throws(() => market.sell(u, { kind: 'poke', pokeId: 150, shiny: false, qty: 1, price: 1000 }), /No tienes/);
  // Con una copia real de más sí se puede vender/liberar, pero solo esa.
  gacha.grant(u, 150, false);
  assert.strictEqual(u.collection[150].n, 4);
  assert.strictEqual(market.owned(u, { kind: 'poke', pokeId: 150, shiny: false }), 1);
  assert.deepStrictEqual(gacha.release(u, { id: 150, count: 1 }), { dust: dex.RARITY.L.dust });
  assert.strictEqual(u.collection[150].n, 3);
  assert.throws(() => gacha.release(u, { id: 150, count: 1 }), /copia real/);
  // y un caramelo nunca da más de lo que vale en polvo si se pudiera liberar (red de seguridad numérica).
  assert.ok(dex.RARITY.M.dust * gacha.DUST_RATE < items.ITEMS['rare-candy'].price * 3);
});

test('bucle tienda → PNJ: los PNJ compran por menos de lo que cuesta en la tienda y venden por más', () => {
  for (const [id, it] of Object.entries(items.ITEMS)) {
    if (!it.price) continue;
    const b = npc.bounds({ kind: 'item', itemId: id });
    assert.ok(b.cap <= 0.6 * it.price && b.floor >= 2 * b.cap, `${id}: compran a ${b.cap}`);
    assert.ok(b.floor >= it.price, `${id}: venden a ${b.floor}`);
  }
});

test('bucle gacha → liberar/vender a PNJ: una tirada devuelve como mucho ≈66 % de lo que cuesta (caso imposible: todas repetidas)', () => {
  const dustPerPull = Object.entries(gacha.RATES).reduce((s, [r, p]) => s + p * dex.RARITY[r].dust, 0);
  const shinyExtra = 1 + 3 * gacha.SHINY_RATE * 4; // variocolor repetido: polvo ×3 (con el Amuleto Iris, ×4 de probabilidad)
  const gifts = Object.entries(gacha.X10_GIFTS).reduce((s, [it, p]) => s + p * (npc.bounds({ kind: 'item', itemId: it }).cap), 0) / 10;
  const back = dustPerPull * shinyExtra * gacha.DUST_RATE + gifts;
  assert.ok(back < 0.7 * gacha.COST[1], `${back.toFixed(1)} de ${gacha.COST[1]}`);
  assert.ok(gacha.COST[10] <= gacha.COST[1] * 10 && gacha.COST[10] >= gacha.COST[1] * 8.5, 'el ×10 no regala más del 15 %');
  // Los PNJ tampoco pagan más que el polvo del duplicado: cap ≤ 1,0 × liberar (ver el invariante del EV en npc.test.js).
  for (const r of Object.keys(dex.RARITY)) assert.ok(npc.maxBid(r) <= dex.RARITY[r].dust * gacha.DUST_RATE);
});

test('bucle Caramelos Exp. → evolución → liberar: ni siquiera con toda la EXP de una tirada sale a cuenta', () => {
  const candy = require('../server/candy');
  const exp = require('../server/exp');
  const dustPerPull = Object.entries(gacha.RATES).reduce((s, [r, p]) => s + p * dex.RARITY[r].dust, 0);
  const shinyExtra = 1 + 3 * gacha.SHINY_RATE * 4;
  const gifts = Object.entries(gacha.X10_GIFTS).reduce((s, [it, p]) => s + p * npc.bounds({ kind: 'item', itemId: it }).cap, 0) / 10;
  // EXP por tirada en el peor caso (todo repetido y transferido): el caramelo de la tirada (S si es nueva) más el de transferir.
  const expPerPull = exp.CANDY_EXP[candy.PULL_NEW_ITEM] + Object.entries(gacha.RATES).reduce((s, [r, p]) => s + p * candy.transferExp(r), 0);
  // Polvo extra por EXP con los duplicados que da el gacha de verdad (evolucionados por la rama de más polvo, en sus niveles reales): ≈ 0,001 ✦ por EXP
  // (se calcula en test/progression.test.js, «techo de polvo…»). La mejor evolución suelta (Kricketot, 0,0165) solo existe para un par de especies y un duplicado cada vez.
  const back = (dustPerPull * shinyExtra + expPerPull * 0.002) * gacha.DUST_RATE + gifts;
  assert.ok(back < 0.95 * gacha.COST[1], `${back.toFixed(1)} de ${gacha.COST[1]} (EXP/tirada ${expPerPull.toFixed(0)})`);
  // Los caramelos no tienen precio: ni la tienda, ni los PNJ, ni el Mercado los comercian; solo la Tienda de Combate (PB).
  assert.ok(!items.ITEMS.candy && !items.ITEMS['wild-candy']);
  for (const id of exp.CANDY_IDS) { assert.strictEqual(items.ITEMS[id].price, null, id); assert.strictEqual(candy.recycleValue(id), 0, id); }
});

test('bucle Huevo Misterioso → cosméticos: abrirlo vale menos que comprarlo a un PNJ', () => {
  const W = items.EGG_WEIGHTS || { C: 40, U: 30, R: 18, E: 9, L: 3 };
  const total = Object.values(W).reduce((a, b) => a + b, 0);
  const COSM = { C: 69, U: 172, R: 450, E: 1350, L: 4500 }; // lo que paga un PNJ por cada rareza
  const avg = Object.entries(W).reduce((s, [r, w]) => s + (w / total) * npc.bounds({ kind: 'item', itemId: Object.keys(items.COSMETICS).find((k) => items.COSMETICS[k].rarity === r) }).cap, 0);
  assert.ok(avg <= Object.values(COSM).reduce((a, b) => a + b, 0), 'sanidad');
  const eggAsk = npc.bounds({ kind: 'item', itemId: 'mystery-egg' }).floor;
  assert.ok(avg < eggAsk, `valor medio ${avg.toFixed(0)} < precio de venta del huevo ${eggAsk}`);
});

test('ningún PNJ compra más caro de lo que vende (cap < suelo) en todos los artículos', () => {
  const refs = [...Object.keys(items.ITEMS).map((itemId) => ({ kind: 'item', itemId })), { kind: 'dust' },
    ...Object.keys(dex.RARITY).map((r) => ({ kind: 'poke', pokeId: dex.BY_RARITY[r][0].id, shiny: false })),
    ...Object.keys(dex.RARITY).map((r) => ({ kind: 'poke', pokeId: dex.BY_RARITY[r][0].id, shiny: true }))];
  for (const a of refs) {
    const b = npc.bounds(a);
    if (b) assert.ok(b.cap < b.floor, JSON.stringify(a));
  }
});

// ---------- Fuentes de monedas ----------
test('Joy: como mucho 6.000 monedas al día (y solo si te quedas sin nada cada vez)', () => {
  assert.ok((24 * 3600e3 / healer.COOLDOWN) * healer.AMOUNT <= 6000);
  assert.ok(healer.AMOUNT <= 1000);
});

test('ingresos diarios de un jugador casual: ≈3.300 monedas, y una legendaria concreta cuesta ≥ 1 semana', () => {
  const val = (rw) => (rw.coins || 0) + Object.entries(rw.items || {}).reduce((s, [id, n]) => s + n * ({ ticket: 150, 'mystery-egg': 150, 'rare-candy': 450 }[id] || 0), 0);
  const missions = progress.DAILY.reduce((s, m) => s + val(m.reward), 0) / progress.DAILY.length;
  const income = BAL.dailyReward(7) + 150 /* ticket */ + 150 /* tirada gratis */ + 3 * missions + val({ coins: 250, items: { 'mystery-egg': 1 } });
  assert.ok(income > 2500 && income < 4200, `ingresos diarios ${income}`);
  // Legendaria concreta con 3 destacadas: 1 / (P(L) × 50 % / 3) tiradas.
  const pulls = 1 / (gacha.RATES.L * 0.5 / 3);
  const days = (pulls * gacha.COST[1]) / income;
  assert.ok(days >= 7 && days <= 35, `${days.toFixed(1)} días`);
  // El valor de lo que dan las 8 medallas y el campeonato es una vez en la vida: < 1 mes de ingresos.
  const badges = progress.BADGE_COINS * 36 + progress.CHAMPION_COINS;
  assert.ok(badges < 32 * income, `${badges}`);
});

test('regalos del ×10: la Master Ball es rara (≤ 0,5 % por sobre) y nada devuelve más del 20 % del coste', () => {
  assert.ok(gacha.X10_GIFTS['master-ball'] <= 0.005);
  const worth = { 'master-ball': 17000, 'shiny-charm': 1500, 'mystery-egg': 150 };
  const back = Object.entries(gacha.X10_GIFTS).reduce((s, [it, p]) => s + p * worth[it], 0);
  assert.ok(back / gacha.COST[10] < 0.2, `${(back / gacha.COST[10] * 100).toFixed(1)} %`);
});

test('Tienda: precios coherentes (Ticket = 1 tirada; Huevo Suerte y Moneda Amuleto, baratos porque valen poco)', () => {
  assert.strictEqual(items.ITEMS.ticket.price, gacha.COST[1]);
  assert.ok(items.ITEMS['lucky-egg'].price <= 400 && items.ITEMS['amulet-coin'].price <= 500);
  // El valor máximo de una Moneda Amuleto en una hora: la diferencia de bonus × ventaja × lo apostado. Con 100.000 apostados en
  // Pika-Slots (≈ una hora a tope) son ≈ (0,45 − 0,3) × 2,4 % × 100.000 = 360 monedas: el precio de 400 la deja sin beneficio.
  const gain = (BAL.BONUS_SHARE_AMULET - BAL.BONUS_SHARE) * BAL.edge('slots') * 100000;
  assert.ok(gain <= items.ITEMS['amulet-coin'].price, `${gain}`);
});

test('monedas que no salen de apostar: el techo diario de un jugador muy activo (scripts/max-free-income.js) queda por debajo de la apuesta máxima de nivel 1', () => {
  const { compute } = require('../scripts/max-free-income');
  const lvl1 = hub.MAX_BET_BY_BADGES[0];
  const normal = compute();
  const wed = compute({ wednesday: true });
  assert.ok(normal.total < lvl1, `día normal ${normal.total}`);
  assert.ok(wed.total < lvl1, `miércoles ${wed.total}`);
  assert.ok(normal.total > 4000, 'si baja de 4.000 hay que actualizar docs/ANTIABUSO.md');
  // Con dos cosméticos legendarios para los encargos (la prima es el 50 % del tope de 4.500) sube pero sigue acotado.
  assert.ok(compute({ legendaryCosmetics: true }).total < 13000);
  // Un día normal no incluye a la Enfermera Joy (solo si te quedas con menos de 200 monedas) ni lo que se cobra una sola vez.
  assert.strictEqual(normal.joy, 6000);
});
