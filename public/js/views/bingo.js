// Bingo Pokémon (multijugador por rondas, ver server/games/bingo.js). Cada número es el Pokémon de ese nº de la Pokédex.
// El servidor manda las bolas una sola vez al empezar el sorteo y aquí se animan con el reloj (poco ancho de banda).
import { viewAlive } from '../gamekit.js';
import { S, h, fmt, act, emit, sfx, bus, sprite, betInput, confirmBet } from '../core.js';
import { winFx, confetti } from '../fx.js';

const LETTERS = ['B', 'I', 'N', 'G', 'O'];
const nameOf = (n) => (S.dexById.get(n) || {}).name || `#${n}`;

export default {
  id: 'bingo', title: 'Bingo Pokémon', icon: '🎱',
  mount(root) {
    const cfg = S.data.bingo;
    const price = betInput(100, 'bingo');
    const timer = h('div', { class: 'race-timer' });
    const banner = h('div', { class: 'race-banner' }, 'Entrando en la sala…');
    const ballBox = h('div', { class: 'bingo-ball' });
    const history = h('div', { class: 'bingo-history' });
    const cardsBox = h('div', { class: 'bingo-cards' });
    const playersBox = h('div', { class: 'stack' });
    const resultBox = h('div', { class: 'stack' });
    let st = null;
    let mine = { round: 0, cards: [], stake: 0 };
    let offset = 0;
    let raf = null;
    let count = 1;
    let shownBalls = -1;
    let builtFor = '';
    let cells = [];

    const drawnNow = () => {
      if (!st || !st.balls) return 0;
      if (st.phase !== 'drawing') return st.balls.length;
      return Math.max(0, Math.min(st.balls.length, Math.floor((Date.now() + offset - st.drawStart) / st.ballMs)));
    };

    function buildCards() {
      builtFor = `${mine.round}:${mine.cards.length}`;
      cells = mine.cards.map((c) => {
        const grid = c.card.map((n, i) => (i === 12
          ? h('div', { class: 'bcell free', title: 'Casilla gratis' }, '★')
          : h('div', { class: 'bcell', title: `${LETTERS[i % 5]} ${n} · ${nameOf(n)}` }, h('img', { class: 'pixel', src: sprite(n), alt: nameOf(n), loading: 'lazy' }), h('span', { class: 'bnum' }, n))));
        const foot = h('div', { class: 'bingo-foot small muted' });
        const gridEl = h('div', { class: 'bingo-grid' }, grid);
        const el = h('div', { class: 'bingo-card card' },
          h('div', { class: 'bingo-letters' }, LETTERS.map((l) => h('span', {}, l))), gridEl, foot);
        return { el, grid: gridEl, foot, c };
      });
      cardsBox.replaceChildren(...(cells.length ? cells.map((x) => x.el) : [h('p', { class: 'muted' }, 'Todavía no tienes cartones en esta ronda. Compra alguno mientras la compra esté abierta.')]));
      shownBalls = -1;
    }

    // Marca las bolas ya salidas y resalta las líneas completas de cada cartón.
    function mark() {
      const n = drawnNow();
      const drawn = new Set(st && st.balls ? st.balls.slice(0, n) : []);
      for (const x of cells) {
        const done = new Set();
        let lines = 0;
        cfg.lines.forEach((l) => { if (l.every((i) => i === 12 || drawn.has(x.c.card[i]))) { lines++; l.forEach((i) => done.add(i)); } });
        [...x.grid.children].forEach((el, i) => {
          if (i === 12) { el.classList.toggle('on', true); return; }
          el.classList.toggle('on', drawn.has(x.c.card[i]));
          el.classList.toggle('line', done.has(i));
        });
        const mult = cfg.pay[lines] || 0;
        x.foot.textContent = `${fmt(x.c.price)} monedas · ${lines} línea${lines === 1 ? '' : 's'}${mult ? ` · premio ×${mult} = ${fmt(Math.floor(x.c.price * mult))}` : ''}`;
        x.el.classList.toggle('won', mult > 0);
      }
    }

    function showBalls() {
      const n = drawnNow();
      if (n === shownBalls) return;
      const fresh = shownBalls >= 0 && n > shownBalls;
      shownBalls = n;
      const list = st && st.balls ? st.balls.slice(0, n) : [];
      const last = list[list.length - 1];
      ballBox.replaceChildren(last
        ? h('div', { class: 'ball-main' + (fresh ? ' pop' : '') }, h('img', { class: 'pixel', src: sprite(last), alt: nameOf(last) }),
          h('div', {}, h('b', {}, `${LETTERS[Math.floor((last - 1) / 15)]}-${last}`), h('div', { class: 'small muted' }, nameOf(last))))
        : h('div', { class: 'muted small' }, st && st.phase === 'buying' ? 'El bombo gira cuando acabe la compra de cartones.' : 'Sin bolas todavía'));
      history.replaceChildren(...list.slice(-12, -1).reverse().map((b) => h('span', { class: 'chip', title: nameOf(b) }, b)));
      if (fresh) sfx('click');
      mark();
    }

    function renderSide() {
      playersBox.replaceChildren(
        h('b', {}, st && st.players && st.players.length ? 'En esta ronda' : 'Sin jugadores todavía'),
        ...(st && st.players ? st.players.map((p) => h('div', { class: 'small' }, `${p.username} · ${p.cards} ${p.cards === 1 ? 'cartón' : 'cartones'}`)) : []));
      resultBox.replaceChildren(...(st && st.summary && st.summary.length ? [
        h('b', {}, 'Resultados de la ronda'),
        ...st.summary.map((r) => h('div', { class: 'small' }, `${r.username}: ${r.best} línea${r.best === 1 ? '' : 's'} · `, r.paid ? h('b', { class: 'good' }, `+${fmt(r.paid)}`) : h('span', { class: 'muted' }, 'sin premio')))] : []));
    }

    function tick() {
      cancelAnimationFrame(raf);
      if (!st) return;
      const left = Math.max(0, Math.ceil((st.endsAt - (Date.now() + offset)) / 1000));
      timer.textContent = st.phase === 'buying' ? `Compra de cartones · ${left}s` : st.phase === 'drawing' ? '🎱 ¡Sorteo en curso!' : st.phase === 'results' ? `Siguiente ronda en ${left}s` : '';
      showBalls();
      raf = requestAnimationFrame(tick);
    }

    function onState(s) {
      if (!s) return;
      const changedRound = !st || s.round !== st.round;
      st = s;
      offset = (s.now || Date.now()) - Date.now();
      if (changedRound && s.phase === 'buying') { mine = { round: s.round, cards: [], stake: 0 }; buildCards(); }
      banner.textContent = s.phase === 'buying' ? `Ronda #${s.round} · cartones abiertos` : s.phase === 'drawing' ? `Ronda #${s.round} · ${cfg.drawn} bolas de ${cfg.balls}` : s.phase === 'results' ? `Ronda #${s.round} terminada` : 'Sala en reposo';
      renderSide();
      buyBtn.disabled = s.phase !== 'buying';
      buyBtn.title = s.phase === 'buying' ? '' : 'La compra de cartones está cerrada: espera a la siguiente ronda';
      tick();
    }

    async function buy(btn) {
      if (!st || st.phase !== 'buying') return;
      const p = Math.min(cfg.priceMax, price.value);
      if (!(await confirmBet('bingo', p * count))) return;
      const res = await act('bingo:buy', { cards: count, price: p }, btn);
      if (res) { mine = res.mine; sfx('click'); buildCards(); mark(); }
    }

    const countBtns = [1, 2, 3, 6, 12].map((n) => h('button', { class: 'chip' + (n === count ? ' active' : ''), type: 'button', onclick: (e) => { count = n; countBtns.forEach((b) => b.classList.toggle('active', b === e.currentTarget)); } }, n));
    const buyBtn = h('button', { class: 'btn primary', type: 'button', onclick: (e) => buy(e.currentTarget) }, '🎟️ Comprar cartones');
    const payRows = cfg.pay.map((m, l) => (m ? h('li', {}, h('b', {}, `${l} línea${l === 1 ? '' : 's'}`), ` ×${m.toLocaleString('es')}`) : null)).filter(Boolean);

    root.append(
      h('div', { class: 'game-head' }, h('h1', {}, '🎱 Bingo Pokémon'), timer),
      banner,
      h('div', { class: 'bingo-layout' },
        h('div', { class: 'stack' },
          h('div', { class: 'card stack bingo-machine' }, ballBox, history),
          cardsBox),
        h('div', { class: 'stack' },
          h('div', { class: 'card stack' }, price.el,
            h('div', {}, h('div', { class: 'muted small' }, 'Cartones'), h('div', { class: 'row gap wrap' }, countBtns)),
            h('p', { class: 'muted small' }, `Cada cartón cuesta lo que pongas arriba (máx. ${fmt(cfg.priceMax)}) y puedes tener hasta ${cfg.maxCards} por ronda.`),
            buyBtn),
          h('div', { class: 'card stack' }, playersBox, resultBox),
          h('details', { class: 'card rules' }, h('summary', {}, h('b', {}, 'Premios y reglas')),
            h('p', { class: 'small' }, `Salen ${cfg.drawn} de las ${cfg.balls} bolas (cada número es el Pokémon de ese nº de la Pokédex). Tu cartón paga según las líneas completas (filas, columnas y diagonales; el centro es gratis), multiplicando lo que pagaste por él. Juegas contra la casa: los demás jugadores comparten el sorteo, no el premio. Devuelve de media el 96,9 %.`),
            h('ul', { class: 'small bingo-pay' }, payRows)))));

    this.offs = [
      bus.on('bingo', onState),
      bus.on('bingo:payout', (p) => {
        if (p.paid) { sfx('big'); confetti({ count: 40 }); winFx(p.paid, p.stake, { el: banner, icon: '🎱' }); banner.append(h('div', { class: 'good' }, `¡Ganaste ${fmt(p.paid)} monedas!`)); } else if (p.stake) sfx('lose');
      }),
    ];
    this.alive = viewAlive(root);
    emit('bingo:watch', {}).then((res) => {
      if (!this.alive()) return;
      mine = res.mine || mine;
      buildCards();
      onState(res.state);
    }).catch((e) => { banner.textContent = e.message || 'No se pudo entrar en la sala.'; });
    this.stop = () => cancelAnimationFrame(raf);
  },
  unmount() {
    this.offs.forEach((f) => f());
    this.stop();
    emit('bingo:unwatch', {}).catch(() => {});
  },
};
