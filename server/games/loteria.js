'use strict';
// Lotería Pokémon (de pago; distinta de la Lotería ID gratuita de server/lottery.js).
//
//  · Boletos de 4 cifras (0000-9999) a un precio fijo por boleto, hasta MAX_TICKETS por jugador y sorteo. El número se elige o sale al azar.
//  · Un sorteo al día, a las 19:00 UTC (20:00 en invierno y 21:00 en verano en España). El número sale de sha256(semilla secreta + sorteo):
//    nadie puede conocerlo antes y el servidor no lo enseña hasta que ha pasado la hora.
//  · Premio según cuántas cifras FINALES coinciden (como en la Lotería de los juegos), pagado por la casa, × el precio del boleto:
//    1 cifra ×5 · 2 cifras ×30 · 3 cifras ×200 · 4 cifras ×700. RTP exacto 97,00 % (BAL.RTP.loteria).
//  · Sin temporizadores por sorteo: el servidor puede estar dormido a la hora del sorteo. Al arrancar, cada minuto y al consultar se liquidan
//    los sorteos ya vencidos (`settleDue`). Los boletos viven en `db.data.loteria`, así que un reinicio no pierde nada.
const crypto = require('crypto');
const db = require('../db');
const hub = require('../hub');
const { randInt } = require('../rng');

const DIGITS = 4;
const MOD = 10 ** DIGITS;
const PRICE_MAX = 1000;
const MAX_TICKETS = 20; // por jugador y sorteo
const DRAW_HOUR_UTC = 19;
const DAY = 864e5;
// Multiplicador según las cifras finales que coinciden (0 = nada). Probabilidad exacta: 0,9·10⁻ᵏ  →  RTP = 0,09·5 + 0,009·30 + 0,0009·200 + 0,0001·700.
const PRIZE = [0, 5, 30, 200, 700];
const PROB = [0.9, 0.09, 0.009, 0.0009, 0.0001];
const HIST = 5;

const pad = (n) => String(n).padStart(DIGITS, '0');
const validNumber = (s) => typeof s === 'string' && /^\d{4}$/.test(s);
const dayKey = (t) => new Date(t).toISOString().slice(0, 10);
const drawAt = (id) => Date.parse(`${id}T${String(DRAW_HOUR_UTC).padStart(2, '0')}:00:00Z`);
// Sorteo al que entran los boletos comprados ahora: el de hoy si aún no ha pasado la hora, si no el de mañana.
const currentId = (now = Date.now()) => (now < drawAt(dayKey(now)) ? dayKey(now) : dayKey(now + DAY));
// Último sorteo ya celebrado.
const lastId = (now = Date.now()) => (now >= drawAt(dayKey(now)) ? dayKey(now) : dayKey(now - DAY));

const store = () => (db.data.loteria ||= { tickets: {} });
const seed = () => (db.data.state.loteriaSeed ||= crypto.randomBytes(16).toString('hex'));
const numberFor = (id) => pad(crypto.createHash('sha256').update(`${seed()}:loteria:${id}`).digest().readUInt32BE(0) % MOD);

// Cifras finales que coinciden (contiguas desde el final).
function matchDigits(ticket, number) {
  let k = 0;
  while (k < DIGITS && ticket[DIGITS - 1 - k] === number[DIGITS - 1 - k]) k++;
  return k;
}
const prizeMult = (ticket, number) => PRIZE[matchDigits(ticket, number)];
// RTP exacto: se recorren los 10.000 boletos contra un número cualquiera (por simetría vale todo) y se promedia el premio.
function rtp() {
  let total = 0;
  for (let n = 0; n < MOD; n++) total += prizeMult(pad(n), '0000');
  return total / MOD;
}

function buy(user, { count, price, numbers }) {
  if (user.npc) throw new Error('Los comerciantes NPC no juegan a la lotería.');
  count = Number(count);
  price = Number(price);
  if (!Number.isInteger(count) || count < 1) throw new Error('Elige cuántos boletos quieres.');
  if (!Number.isInteger(price) || price < 1) throw new Error('Precio de boleto no válido.');
  if (price > PRICE_MAX) throw new Error(`Cada boleto cuesta como mucho ${PRICE_MAX.toLocaleString('es')} monedas.`);
  const chosen = Array.isArray(numbers) ? numbers.slice(0, count) : [];
  if (chosen.some((n) => !validNumber(n))) throw new Error('Los números son de 4 cifras (0000-9999).');
  settleDue();
  const id = currentId();
  const day = (store().tickets[id] ||= {});
  const mine = day[user.id] || [];
  if (mine.length + count > MAX_TICKETS) throw new Error(`Puedes comprar como mucho ${MAX_TICKETS} boletos por sorteo (te quedan ${MAX_TICKETS - mine.length}).`);
  hub.takeBet(user, count * price, 'loteria');
  for (let i = 0; i < count; i++) mine.push({ n: chosen[i] || pad(randInt(0, MOD - 1)), p: price });
  day[user.id] = mine;
  db.save();
  return view(user);
}

// Liquida los sorteos vencidos (cada boleto se paga una sola vez: el sorteo se borra al liquidarlo).
function settleDue(now = Date.now()) {
  const st = store();
  let settled = 0;
  for (const id of Object.keys(st.tickets).sort()) {
    if (drawAt(id) > now) continue;
    const number = numberFor(id);
    for (const [uid, tickets] of Object.entries(st.tickets[id])) {
      const user = db.userById(uid);
      if (!user) continue;
      const stake = tickets.reduce((s, t) => s + t.p, 0);
      const won = tickets.map((t) => ({ n: t.n, p: t.p, k: matchDigits(t.n, number), paid: Math.floor(t.p * prizeMult(t.n, number)) }));
      const win = won.reduce((s, t) => s + t.paid, 0);
      const pay = win > 0 ? hub.pay(user, win, stake, 'loteria') : { paid: 0, bonus: 0 };
      (user.lotHist ||= []).unshift({ id, number, stake, paid: pay.paid, tickets: won });
      user.lotHist.length = Math.min(user.lotHist.length, HIST);
      hub.emitUser(uid, 'loteria:result', { id, number, stake, ...pay, tickets: won });
      hub.pushMe(user);
      settled++;
    }
    delete st.tickets[id];
  }
  if (settled) db.save();
  return settled;
}

function view(user, now = Date.now()) {
  settleDue(now);
  const id = currentId(now);
  const mine = (store().tickets[id] || {})[user.id] || [];
  const past = lastId(now);
  return {
    id, drawAt: drawAt(id), now, prizes: PRIZE, probs: PROB, priceMax: PRICE_MAX, maxTickets: MAX_TICKETS, digits: DIGITS,
    mine: mine.map((t) => ({ n: t.n, p: t.p })),
    last: { id: past, number: numberFor(past), at: drawAt(past) },
    hist: (user.lotHist || []).slice(0, HIST),
  };
}

let interval = null;
function start() {
  settleDue();
  if (!interval) { interval = setInterval(() => { try { settleDue(); } catch (e) { console.error('Error en la lotería:', e); } }, 60000); if (interval.unref) interval.unref(); }
}

module.exports = { buy, view, settleDue, start, matchDigits, prizeMult, rtp, numberFor, currentId, lastId, drawAt, PRIZE, PROB, PRICE_MAX, MAX_TICKETS, DIGITS };
