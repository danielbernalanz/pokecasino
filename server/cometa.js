'use strict';
// Evento «El Cometa Milenario» (Año Nuevo 2027): 11 retos que se cumplen jugando con normalidad + una ceremonia
// final («las 12 campanadas») tras la que Jirachi concede un deseo. Todo está en hitos de UNA sola vez por cuenta:
//  - Recompensas pequeñas y fijas (monedas y Tickets Gacha) más cosméticos exclusivos e intransferibles (`key`).
//  - Los retos piden jugar, no regalar ni comerciar, así que las cuentas gemelas no ganan nada extra.
//  - Se activa solo por fecha (sin temporizadores ni difusiones): el estado vive en u.cometa y en el `me` privado.
const db = require('./db');
const hub = require('./hub');

const START = Date.parse('2026-12-31T23:00:00Z');
const END = Date.parse('2027-01-06T23:00:00Z'); // igual que el evento «nuevoano»: 7-01 00:00 hora de España

// `n` = veces necesarias; `count(ev, d, c)` = cuánto suma este evento (0 = nada).
const RETOS = [
  { id: 'brindis', name: 'Primer brindis', desc: 'Reclama el regalo diario', n: 1, link: '#/lobby', count: (e) => (e === 'daily' ? 1 : 0) },
  { id: 'fuegos', name: 'Fuegos artificiales', desc: 'Juega 12 partidas de lo que quieras', n: 12, link: '#/slots', count: (e) => (e === 'play' ? 1 : 0) },
  { id: 'tablillas', name: 'Las tres tablillas', desc: 'Haz 3 tiradas del Gacha', n: 3, link: '#/gacha', count: (e) => (e === 'pull' ? 1 : 0) },
  { id: 'guardianes', name: 'Guardianes de la estrella', desc: 'Gana 3 combates', n: 3, link: '#/combates', count: (e) => (e === 'battle_win' ? 1 : 0) },
  { id: 'reyes', name: 'Tres Reyes, tres juegos', desc: 'Gana en 3 juegos distintos', n: 3, link: '#/blackjack',
    count: (e, d, c) => { if (e !== 'win' || !d.game || c.j.includes(d.game)) return 0; c.j.push(d.game); return 1; } },
  { id: 'sabio', name: 'El sabio de Oriente', desc: 'Acierta 3 preguntas del Quiz', n: 3, link: '#/quiz', count: (e) => (e === 'quiz_correct' ? 1 : 0) },
  { id: 'bingo', name: 'Bingo del cometa', desc: 'Compra cartones en el Bingo Pokémon', n: 2, link: '#/bingo', count: (e, d) => (e === 'play' && d.game === 'bingo' ? 1 : 0) },
  { id: 'loteria', name: 'Lotería de Reyes', desc: 'Compra un boleto de la Lotería Pokémon', n: 1, link: '#/loteria', count: (e, d) => (e === 'play' && d.game === 'loteria' ? 1 : 0) },
  { id: 'objetos', name: 'Regalos de la estrella', desc: 'Usa 3 objetos de la Mochila', n: 3, link: '#/bag', count: (e) => (e === 'item_use' ? 1 : 0) },
  { id: 'companero', name: 'Buen compañero', desc: 'Cuida a tu compañero 3 veces', n: 3, link: '#/trainer', count: (e) => (e === 'buddy' ? 1 : 0) },
  { id: 'victorias', name: 'Racha de buena suerte', desc: 'Gana 5 partidas', n: 5, link: '#/slots', count: (e) => (e === 'win' ? 1 : 0) },
];
const DESEOS = { amistad: 'cometa-amistad', aventura: 'cometa-aventura', fortuna: 'cometa-fortuna' };
// Hito (campanadas completadas) → recompensa. Valores fijos y pequeños; ninguno es repetible.
const HITOS = {
  3: { tickets: 5, title: 'cometa-vigia', text: '5 Tickets Gacha y el título «Vigía del Cometa»' },
  6: { coins: 1000, item: 'back-cometa', text: '1.000 monedas y el Dorso Cometa Milenario' },
  9: { coins: 2000, item: 'frame-cometa', text: '2.000 monedas y el Marco Cometa Milenario' },
};
const FINAL = { coins: 3000, tickets: 10 };
const ok = (c) => Object.keys(c.ok).length;

const stateOf = (u) => (u.cometa ||= { p: {}, ok: {}, j: [], h: [], fin: null });
const active = (now = Date.now()) => now >= START && now < END;
const say = (u, text) => { hub.emitUser(u.id, 'toast', { kind: 'quest', text }); require('./notify').push(u, { kind: 'quest', text, link: '#/cometa' }); };

function pay(u, r, reason) {
  if (r.coins) { u.coins += r.coins; hub.ledger(u, r.coins, 'reward', reason); }
  if (r.tickets) { u.items ||= {}; u.items.ticket = (u.items.ticket || 0) + r.tickets; }
  if (r.item) { u.items ||= {}; u.items[r.item] = 1; }
  if (r.title) { const t = u.progress.titles; if (!t.includes(r.title)) t.push(r.title); }
}

function onEvent(u, ev, d = {}, now = Date.now()) {
  if (!u || u.npc || !u.progress || !active(now)) return;
  const c = stateOf(u);
  if (c.fin) return;
  for (const r of RETOS) {
    if (c.ok[r.id]) continue;
    const add = r.count(ev, d, c);
    if (!add) continue;
    c.p[r.id] = Math.min(r.n, (c.p[r.id] || 0) + add);
    if (c.p[r.id] < r.n) continue;
    c.ok[r.id] = now;
    const total = ok(c);
    let text = `🌠 Campanada ${total}/12: ${r.name}`;
    const hito = HITOS[total];
    if (hito && !c.h.includes(total)) { c.h.push(total); pay(u, hito, `Cometa Milenario · campanada ${total}`); text += ` · ${hito.text}`; }
    if (total === RETOS.length) text += ' · ¡Ya puedes despertar a Jirachi!';
    say(u, text);
  }
}

// Ceremonia final: exige los 11 retos. Síncrona y de una sola vez.
function despertar(u, { deseo } = {}, now = Date.now()) {
  if (u.npc || !u.progress) throw new Error('No disponible.');
  const c = stateOf(u);
  if (c.fin) throw new Error('Jirachi ya concedió tu deseo.');
  if (typeof deseo !== 'string' || !Object.hasOwn(DESEOS, deseo)) throw new Error('Elige uno de los tres deseos.');
  if (ok(c) < RETOS.length) throw new Error('Aún te faltan campanadas por completar.');
  c.fin = { at: now, deseo };
  pay(u, { ...FINAL, title: DESEOS[deseo] }, 'Cometa Milenario · deseo de Jirachi');
  db.save();
  hub.feed('event', `🌠 ${u.username} despertó a Jirachi en el Cometa Milenario`);
  return { deseo };
}

const mini = (u, now = Date.now()) => {
  const c = u && u.cometa;
  if (!active(now) && !(c && ok(c) === RETOS.length && !c.fin)) return c && c.fin ? { fin: c.fin.deseo } : null;
  return { p: c ? c.p : {}, ok: c ? Object.keys(c.ok) : [], fin: c && c.fin ? c.fin.deseo : null };
};
const badge = (u) => (u.cometa && u.cometa.fin ? { n: RETOS.length + 1, deseo: u.cometa.fin.deseo } : null);

const STATIC = { start: START, end: END, retos: RETOS.map(({ id, name, desc, n, link }) => ({ id, name, desc, n, link })), hitos: HITOS, final: FINAL, deseos: Object.keys(DESEOS) };

module.exports = { START, END, RETOS, HITOS, FINAL, DESEOS, STATIC, active, onEvent, despertar, mini, badge };
