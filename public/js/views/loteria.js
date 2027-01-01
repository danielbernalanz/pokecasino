// Lotería Pokémon (de pago, ver server/games/loteria.js): boletos de 4 cifras y premio según las cifras finales que coinciden.
// Un sorteo al día; el número no se conoce hasta que ha pasado la hora. (La Lotería ID gratuita está en Mi entrenador.)
import { viewAlive } from '../gamekit.js';
import { S, h, fmt, act, emit, sfx, bus, toast, betInput, confirmBet } from '../core.js';
import { winFx, confetti, reduced } from '../fx.js';

const digits = (num, match = 0) => h('div', { class: 'lot-digits', 'aria-label': `Número ${num}` }, [...num].map((d, i) => h('span', { class: 'lot-d' + (i >= num.length - match ? ' hit' : '') }, d)));
const when = (t) => new Date(t).toLocaleString('es-ES', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Madrid' });
const dayOf = (id) => new Date(`${id}T12:00:00Z`).toLocaleDateString('es-ES', { day: 'numeric', month: 'long', timeZone: 'UTC' });

export default {
  id: 'loteria', title: 'Lotería Pokémon', icon: '🎟️',
  mount(root) {
    const self = this;
    const price = betInput(100, 'loteria');
    const box = h('div', { class: 'stack lot-panel' }, h('p', { class: 'muted small' }, 'Cargando…'));
    const timer = h('div', { class: 'race-timer' });
    const numInput = h('input', { type: 'text', inputmode: 'numeric', maxlength: 4, class: 'bet-input lot-input', placeholder: '0000', 'aria-label': 'Tu número de 4 cifras' });
    let v = null;
    let loading = false;

    async function load() {
      if (loading) return;
      loading = true;
      try { v = await emit('loteria:state', {}); self.off = v.now - Date.now(); render(); } catch (e) { box.replaceChildren(h('p', { class: 'bad' }, e.message || 'No se pudo cargar la lotería.')); } finally { loading = false; }
    }

    async function buy(count, numbers, btn) {
      const p = Math.min(v.priceMax, price.value);
      if (!(await confirmBet('loteria', p * count, { what: 'gastar' }))) return;
      const res = await act('loteria:buy', { count, price: p, numbers }, btn);
      if (!res) return;
      v = res; sfx('click'); numInput.value = ''; render();
      toast(`🎟️ ${count} boleto${count === 1 ? '' : 's'} para el sorteo del ${dayOf(v.id)}`, 'success');
    }

    function render() {
      const left = v.maxTickets - v.mine.length;
      const prizeRows = [4, 3, 2, 1].map((k) => h('li', {}, h('b', {}, `${k} cifra${k === 1 ? '' : 's'} finales`), ` ×${v.prizes[k].toLocaleString('es')}`, h('span', { class: 'muted small' }, ` · 1 de cada ${Math.round(1 / v.probs[k]).toLocaleString('es')}`)));
      const mineEl = v.mine.length
        ? h('div', { class: 'lot-tickets' }, v.mine.map((t) => h('div', { class: 'lot-ticket', title: `${fmt(t.p)} monedas` }, digits(t.n), h('span', { class: 'small muted' }, fmt(t.p)))))
        : h('p', { class: 'muted small' }, 'Aún no tienes boletos para este sorteo.');
      const histEl = v.hist.length ? h('div', { class: 'stack' }, h('b', {}, 'Tus últimos sorteos'), ...v.hist.map((r) => h('div', { class: 'row gap wrap small' },
        h('span', { class: 'muted' }, dayOf(r.id)), digits(r.number), h('span', {}, `${r.tickets.length} boleto${r.tickets.length === 1 ? '' : 's'} · `), r.paid ? h('b', { class: 'good' }, `+${fmt(r.paid)}`) : h('span', { class: 'muted' }, 'sin premio')))) : null;
      box.replaceChildren(
        h('div', { class: 'card stack' }, h('div', { class: 'small muted' }, `Último sorteo (${dayOf(v.last.id)})`), digits(v.last.number),
          h('div', { class: 'small muted' }, 'Se cuentan las cifras finales: cuantas más coincidan, más pagan.')),
        h('div', { class: 'card stack' }, h('b', {}, `Sorteo del ${when(v.drawAt)} (hora de España)`),
          mineEl, h('div', { class: 'small muted' }, `${v.mine.length} de ${v.maxTickets} boletos`)),
        h('div', { class: 'card stack' }, price.el,
          h('div', { class: 'row gap wrap' }, numInput,
            h('button', { class: 'btn primary', type: 'button', disabled: left < 1, onclick: (e) => {
              const n = numInput.value.trim();
              if (!/^\d{4}$/.test(n)) { toast('Escribe un número de 4 cifras (0000-9999).', 'error'); return; }
              buy(1, [n], e.currentTarget);
            } }, '🎟️ Comprar mi número')),
          h('div', { class: 'row gap wrap' }, [1, 5, 10, 20].map((c) => h('button', { class: 'btn', type: 'button', disabled: c > left, onclick: (e) => buy(c, [], e.currentTarget) }, `🎲 ${c} al azar`))),
          h('p', { class: 'muted small' }, `Cada boleto cuesta lo que pongas (máx. ${fmt(v.priceMax)}); el premio se multiplica por ese precio. Los premios se pagan solos cuando pasa la hora del sorteo, aunque no estés conectado.`)),
        h('details', { class: 'card rules', open: true }, h('summary', {}, h('b', {}, 'Premios')),
          h('ul', { class: 'small' }, prizeRows),
          h('p', { class: 'muted small' }, 'Devuelve de media el 97 %. Los boletos de un sorteo que ya se ha celebrado no se pueden cambiar.')),
        histEl ? h('div', { class: 'card stack' }, histEl) : null);
    }

    function tick() {
      if (v) {
        const ms = v.drawAt - (Date.now() + this.off);
        if (ms <= 0) { timer.textContent = 'Sorteando…'; load(); } else {
          const m = Math.floor(ms / 60000);
          timer.textContent = m >= 60 ? `Faltan ${Math.floor(m / 60)} h ${m % 60} min` : `Faltan ${m} min ${Math.floor((ms % 60000) / 1000)} s`;
        }
      }
      this.tm = setTimeout(() => tick.call(this), 1000);
    }

    root.append(h('div', { class: 'game-head' }, h('h1', {}, '🎟️ Lotería Pokémon'), timer), box);
    this.off = 0;
    this.alive = viewAlive(root);
    this.offs = [bus.on('loteria:result', (r) => {
      if (!this.alive()) return;
      if (r.paid) { sfx('big'); if (!reduced()) confetti({ count: 40 }); winFx(r.paid, r.stake, { el: box, icon: '🎟️' }); toast(`🎟️ Lotería Pokémon: +${fmt(r.paid)} monedas`, 'success'); } else sfx('lose');
      load();
    })];
    load().then(() => tick.call(this));
  },
  unmount() { this.offs.forEach((f) => f()); clearTimeout(this.tm); },
};
