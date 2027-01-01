'use strict';
// Bingo Pokémon: rondas compartidas por todos los jugadores que están en la sala (como la Gran Carrera), contra la casa.
//
//  · Cartón 5×5 de bingo clásico (B 1-15, I 16-30, N 31-45, G 46-60, O 61-75; el centro es gratis). Cada número es el Pokémon de ese nº de la Pokédex.
//  · Todos los cartones de la ronda se juegan contra la MISMA secuencia de bolas: salen DRAWN (40) de las 75.
//  · Premio fijo por cartón según cuántas de las 12 líneas (5 filas, 5 columnas, 2 diagonales) quedan completas (PAY, × el precio del cartón).
//    Es un juego contra la casa, no un bote repartido entre jugadores: no hay forma de pasarse monedas entre cuentas.
//  · RTP EXACTO con `lineDist()`: se recorren los 2²⁴ subconjuntos de casillas acertadas (96,92 %, por debajo de BAL.RTP.bingo). Los cartones
//    de una misma ronda están correlacionados (misma secuencia), pero la esperanza por cartón no depende de eso.
//  · Solo hay rondas mientras alguien está en la sala: sin nadie mirando no se emite nada (ahorra ancho de banda y actividad de la base).
//  · Las apuestas quedan en `db.data.escrow` ('bingo:<jugador>') hasta el pago; si el servidor se apaga a mitad de ronda se devuelven.
const db = require('../db');
const hub = require('../hub');
const { shuffle } = require('../rng');

const BALLS = 75;
const DRAWN = 40;
const BALL_MS = 600;
const PHASES = { buying: 20000, drawing: DRAWN * BALL_MS + 2500, results: 8000 };
const PRICE_MAX = 1000; // por cartón
const MAX_CARDS = 12; // por jugador y ronda
const MAX_PER_ROUND = 50000; // monedas por jugador y ronda
// Multiplicador del precio del cartón según el nº de líneas completas (0..12). 11 líneas es imposible.
const PAY = [0, 1, 3, 8, 20, 75, 150, 400, 1500, 5000, 15000, 0, 15000];
const ROOM = 'bingo';

const LINES = [];
for (let r = 0; r < 5; r++) LINES.push([0, 1, 2, 3, 4].map((c) => r * 5 + c));
for (let c = 0; c < 5; c++) LINES.push([0, 1, 2, 3, 4].map((r) => r * 5 + c));
LINES.push([0, 6, 12, 18, 24], [4, 8, 12, 16, 20]);
const FREE = 12;

function makeCard() {
  const cols = [0, 1, 2, 3, 4].map((c) => shuffle(Array.from({ length: 15 }, (_, i) => c * 15 + i + 1)).slice(0, 5));
  const card = Array(25).fill(0);
  for (let c = 0; c < 5; c++) for (let r = 0; r < 5; r++) card[r * 5 + c] = cols[c][r];
  card[FREE] = 0;
  return card;
}

// Líneas completas de un cartón con el conjunto de bolas `drawn` (el centro siempre cuenta).
function linesDone(card, drawn) {
  let n = 0;
  for (const l of LINES) if (l.every((i) => i === FREE || drawn.has(card[i]))) n++;
  return n;
}
const prizeFor = (lines, price) => Math.floor(price * (PAY[lines] || 0));

// Distribución exacta del nº de líneas completas con `balls` bolas: P(L) para L = 0..12.
// Con k casillas acertadas de las 24 (hipergeométrica), el conjunto acertado es un subconjunto uniforme de tamaño k.
function lineDist(balls = DRAWN) {
  const masks = LINES.map((l) => l.reduce((m, i) => m | (1 << i), 0));
  const N = Array.from({ length: 25 }, () => Array(13).fill(0));
  const pop = (x) => { x -= (x >>> 1) & 0x55555555; x = (x & 0x33333333) + ((x >>> 2) & 0x33333333); return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24; };
  for (let s = 0; s < (1 << 24); s++) {
    const m = (s & 0xfff) | (1 << FREE) | ((s >>> 12) << 13);
    let L = 0;
    for (let i = 0; i < 12; i++) if ((m & masks[i]) === masks[i]) L++;
    N[pop(s)][L]++;
  }
  const C = (n, k) => { if (k < 0 || k > n) return 0; let r = 1; for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i; return r; };
  const dist = Array(13).fill(0);
  for (let k = 0; k <= 24; k++) {
    const pk = (C(24, k) * C(BALLS - 24, balls - k)) / C(BALLS, balls);
    if (!(pk > 0)) continue;
    for (let L = 0; L <= 12; L++) dist[L] += (pk * N[k][L]) / C(24, k);
  }
  return dist;
}
const rtp = (dist = lineDist()) => dist.reduce((s, p, L) => s + p * PAY[L], 0);

// ---- Ronda compartida ----
let round = null;
let roundNo = 0;
let timer = null;

const later = (fn, ms) => { timer = setTimeout(safe(fn), ms); if (timer.unref) timer.unref(); };
// Un fallo en una ronda no debe tumbar el servidor: se devuelven las apuestas y se reintenta.
const safe = (fn) => () => {
  try { fn(); } catch (e) { console.error('Error en el bingo:', e); refundAll(); round = null; timer = null; if (hub.roomSize(ROOM)) later(newRound, 5000); }
};

function newRound() {
  roundNo++;
  round = { round: roundNo, phase: 'buying', endsAt: Date.now() + PHASES.buying, players: {}, balls: null, drawStart: 0, summary: null };
  broadcast();
  later(startDraw, PHASES.buying);
}

function startDraw() {
  if (!Object.keys(round.players).length) return finish(); // nadie ha comprado: no hay bolas
  round.balls = shuffle(Array.from({ length: BALLS }, (_, i) => i + 1)).slice(0, DRAWN);
  round.phase = 'drawing';
  round.drawStart = Date.now();
  round.endsAt = round.drawStart + PHASES.drawing;
  broadcast();
  later(settle, PHASES.drawing);
}

function settle() {
  const drawn = new Set(round.balls);
  const summary = [];
  for (const [uid, p] of Object.entries(round.players)) {
    db.escrowDel('bingo:' + uid);
    const user = db.userById(uid);
    if (!user) continue;
    const res = p.cards.map((c) => { const lines = linesDone(c.card, drawn); return { lines, mult: PAY[lines] || 0, paid: prizeFor(lines, c.price) }; });
    const win = res.reduce((s, r) => s + r.paid, 0);
    const pay = win > 0 ? hub.pay(user, win, p.stake, 'bingo') : { paid: 0, bonus: 0 };
    summary.push({ username: user.username, cards: p.cards.length, best: Math.max(...res.map((r) => r.lines)), paid: pay.paid });
    hub.emitUser(uid, 'bingo:payout', { round: round.round, stake: p.stake, ...pay, cards: res });
    hub.pushMe(user);
  }
  round.summary = summary.sort((a, b) => b.paid - a.paid || b.best - a.best).slice(0, 10);
  finish();
}

// Fin de la ronda: resultados unos segundos y, si queda alguien en la sala, otra ronda; si no, la sala se duerme.
function finish() {
  round.phase = 'results';
  round.endsAt = Date.now() + (round.balls ? PHASES.results : 1500);
  broadcast();
  later(() => {
    if (hub.roomSize(ROOM) > 0) newRound();
    else { round = null; timer = null; }
  }, round.balls ? PHASES.results : 1500);
}

function publicState() {
  if (!round) return { phase: 'idle', now: Date.now() };
  const players = Object.entries(round.players).map(([uid, p]) => ({ username: (db.userById(uid) || {}).username || '?', cards: p.cards.length }));
  return {
    round: round.round, phase: round.phase, endsAt: round.endsAt, now: Date.now(), drawStart: round.drawStart, ballMs: BALL_MS,
    balls: round.phase === 'buying' ? null : round.balls, players, summary: round.phase === 'results' ? round.summary : null,
  };
}
function broadcast() { hub.emitRoom(ROOM, 'bingo:state', publicState()); }

// Lo que ve cada jugador de la ronda en curso: sus cartones.
function myCards(user) {
  const p = round && round.players[user.id];
  return p ? { round: round.round, stake: p.stake, cards: p.cards } : { round: round ? round.round : 0, stake: 0, cards: [] };
}

function watch(socket, user) {
  socket.join(ROOM);
  if (!round && !timer) newRound();
  return { state: publicState(), mine: myCards(user) };
}
function unwatch(socket) { socket.leave(ROOM); return {}; }

function buy(user, { cards, price }) {
  if (user.npc) throw new Error('Los comerciantes NPC no juegan al bingo.');
  if (!round || round.phase !== 'buying') throw new Error('La compra de cartones está cerrada: espera a la siguiente ronda.');
  cards = Number(cards);
  price = Number(price);
  if (!Number.isInteger(cards) || cards < 1) throw new Error('Elige cuántos cartones quieres.');
  if (!Number.isInteger(price) || price < 1) throw new Error('Precio de cartón no válido.');
  if (price > PRICE_MAX) throw new Error(`Cada cartón cuesta como mucho ${PRICE_MAX.toLocaleString('es')} monedas.`);
  const mine = round.players[user.id] || { cards: [], stake: 0 };
  if (mine.cards.length + cards > MAX_CARDS) throw new Error(`Puedes tener como mucho ${MAX_CARDS} cartones por ronda.`);
  if (mine.stake + cards * price > MAX_PER_ROUND) throw new Error('Límite de apuesta por ronda alcanzado.');
  const stake = hub.takeBet(user, cards * price, 'bingo');
  for (let i = 0; i < cards; i++) mine.cards.push({ card: makeCard(), price });
  mine.stake += stake;
  round.players[user.id] = mine;
  db.escrowSet('bingo:' + user.id, user.id, mine.stake);
  broadcast();
  return { mine: myCards(user) };
}

// Si el servidor se apaga a mitad de ronda devolvemos las apuestas pendientes.
function refundAll() {
  if (timer) { clearTimeout(timer); timer = null; }
  if (!round || round.phase === 'results') return;
  for (const [uid, p] of Object.entries(round.players)) {
    const u = db.userById(uid);
    if (u) { u.coins += p.stake; hub.gameStat(u, 'bingo', -p.stake, 0, -1); }
    db.escrowDel('bingo:' + uid);
  }
  round.players = {};
}

// Solo para pruebas: fija las bolas de la ronda y avanza las fases sin esperar.
const _test = { get round() { return round; }, newRound, startDraw, settle, reset() { if (timer) clearTimeout(timer); timer = null; round = null; } };

module.exports = { watch, unwatch, buy, myCards, publicState, refundAll, makeCard, linesDone, prizeFor, lineDist, rtp, LINES, PAY, BALLS, DRAWN, BALL_MS, PRICE_MAX, MAX_CARDS, MAX_PER_ROUND, PHASES, _test };
