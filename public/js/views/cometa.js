// El Cometa Milenario (ver server/cometa.js): 11 retos que avanzan solos al jugar y una ceremonia final de 12 campanadas.
import { S, h, fmt, act, sfx, bus, toast } from '../core.js';
import { confetti } from '../fx.js';

const DESEOS = {
  amistad: ['💛', 'Amistad', 'Amigo de Jirachi'],
  aventura: ['🧭', 'Aventura', 'Jinete del Cometa'],
  fortuna: ['🌠', 'Fortuna', 'Nacido con Estrella'],
};
const left = (ms) => { const m = Math.max(0, Math.floor(ms / 60000)); return m >= 1440 ? `${Math.floor(m / 1440)} d ${Math.floor((m % 1440) / 60)} h` : `${Math.floor(m / 60)} h ${m % 60} min`; };

export default {
  id: 'cometa', title: 'El Cometa Milenario', icon: '🌠',
  mount(root) {
    const cfg = S.data.cometa;
    const box = h('div', { class: 'stack' });
    let ceremony = false;

    function ceremonia() {
      ceremony = true;
      let n = 0;
      const status = h('p', { class: 'cm-status' }, 'Toca cada campanada para comerte una baya: ¡12 toques al ritmo que quieras!');
      const bell = h('button', { class: 'btn primary cm-bell', type: 'button', onclick: () => {
        n++; sfx('click'); status.textContent = `🔔 Campanada ${n} de 12`;
        if (n >= 12) { bell.disabled = true; wish(); }
      } }, '🔔 Campanada');
      box.replaceChildren(h('div', { class: 'card stack cm-stage' }, h('h2', {}, '🌠 Las 12 campanadas'), status, bell));
      function wish() {
        status.textContent = '¡Jirachi despierta! Pide tu deseo: solo puedes elegir uno y no se puede cambiar.';
        bell.replaceWith(h('div', { class: 'cm-wishes' }, cfg.deseos.map((d) => h('button', { class: 'btn', type: 'button', onclick: async (e) => {
          if (!window.confirm(`¿Pedir el deseo de ${DESEOS[d][1]}? No se puede cambiar.`)) return;
          const res = await act('cometa:despertar', { deseo: d }, e.currentTarget);
          if (res) { sfx('big'); confetti({ count: 60 }); ceremony = false; render(); toast('🌠 ¡Jirachi ha concedido tu deseo!', 'success'); }
        } }, `${DESEOS[d][0]} ${DESEOS[d][1]} · «${DESEOS[d][2]}»`))));
      }
    }

    function render() {
      if (ceremony) return;
      const m = S.me.cometa || { p: {}, ok: [], fin: null };
      const done = new Set(m.ok);
      const total = done.size;
      const now = Date.now();
      const stars = h('div', { class: 'cm-stars' }, Array.from({ length: 12 }, (_, i) => h('span', { class: 'cm-star' + (i < total ? ' on' : '') }, i < 11 ? String(i + 1) : '🔔')));
      const retos = cfg.retos.map((r) => {
        const p = Math.min(r.n, (m.p || {})[r.id] || 0);
        return h('div', { class: 'cm-reto' + (done.has(r.id) ? ' ok' : '') },
          h('div', { class: 'grow' }, h('b', {}, (done.has(r.id) ? '✅ ' : '') + r.name), h('div', { class: 'small muted' }, r.desc), h('div', { class: 'cm-bar' }, h('i', { style: `width:${Math.round(100 * p / r.n)}%` }))),
          done.has(r.id) ? h('span', { class: 'small good' }, '¡Hecho!') : h('a', { class: 'btn small', href: r.link }, `${p}/${r.n} · Ir`));
      });
      const hitos = Object.entries(cfg.hitos).map(([k, v]) => h('li', { class: total >= Number(k) ? 'good' : '' }, `${total >= Number(k) ? '✅' : '🔒'} ${k} campanadas: ${v.text}`));
      const fin = m.fin
        ? h('div', { class: 'card stack' }, h('b', {}, `🌠 Jirachi te concedió el deseo de ${DESEOS[m.fin][1]}`), h('p', { class: 'small muted' }, `Título «${DESEOS[m.fin][2]}» en tu ficha. ¡Gracias por jugar el Cometa Milenario!`))
        : h('div', { class: 'card stack' }, h('b', {}, '🔔 Campanada 12: despertar a Jirachi'),
          h('p', { class: 'small muted' }, `Completa los 11 retos. Premio: ${fmt(cfg.final.coins)} monedas, ${cfg.final.tickets} Tickets Gacha y un título exclusivo a tu elección.`),
          h('button', { class: 'btn primary', type: 'button', disabled: total < 11, onclick: ceremonia }, total < 11 ? `Faltan ${11 - total} retos` : '🌠 Empezar la ceremonia'));
      box.replaceChildren(
        h('div', { class: 'card stack cm-sky' }, h('b', {}, now < cfg.end ? `El cometa brilla: quedan ${left(cfg.end - now)}` : 'El cometa ya se fue, pero la ceremonia sigue abierta si tienes los 11 retos.'), stars),
        fin, h('div', { class: 'card stack' }, h('b', {}, 'Retos'), ...retos),
        h('div', { class: 'card stack' }, h('b', {}, 'Recompensas exclusivas (una vez por cuenta, no se comercian)'), h('ul', { class: 'small' }, hitos)));
    }

    root.append(h('div', { class: 'game-head' }, h('h1', {}, '🌠 El Cometa Milenario')), box);
    render();
    this.off = bus.on('me', render);
  },
  unmount() { this.off && this.off(); },
};
