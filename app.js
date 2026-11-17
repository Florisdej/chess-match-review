import { Chess } from './vendor/chess.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/* ───────────────────────── Classification config ───────────────────────── */

const CLASSES = {
  best:       { label: 'Best move',  sym: '★',  color: 'var(--c-best)' },
  excellent:  { label: 'Excellent',  sym: '✓',  color: 'var(--c-excellent)' },
  good:       { label: 'Good',       sym: '✓',  color: 'var(--c-good)' },
  inaccuracy: { label: 'Inaccuracy', sym: '?!', color: 'var(--c-inaccuracy)' },
  mistake:    { label: 'Mistake',    sym: '?',  color: 'var(--c-mistake)' },
  miss:       { label: 'Missed chance', sym: '✕', color: 'var(--c-miss)' },
  blunder:    { label: 'Blunder',    sym: '??', color: 'var(--c-blunder)' },
  forced:     { label: 'Forced',     sym: '→',  color: 'var(--c-forced)' },
};
const SUMMARY_ORDER = ['best', 'excellent', 'good', 'inaccuracy', 'mistake', 'miss', 'blunder'];
const ERRORS = new Set(['inaccuracy', 'mistake', 'miss', 'blunder']);

const EXAMPLE_PGN = `[Event "Paris Opera"]
[White "Paul Morphy"]
[Black "Duke of Brunswick & Count Isouard"]
[Result "1-0"]

1. e4 e5 2. Nf3 d6 3. d4 Bg4 4. dxe5 Bxf3 5. Qxf3 dxe5 6. Bc4 Nf6 7. Qb3 Qe7
8. Nc3 c6 9. Bg5 b5 10. Nxb5 cxb5 11. Bxb5+ Nbd7 12. O-O-O Rd8 13. Rxd7 Rxd7
14. Rd1 Qe6 15. Bxd7+ Nxd7 16. Qb8+ Nxb8 17. Rd8# 1-0`;

/* ───────────────────────── Engine ───────────────────────── */

class Engine {
  constructor() {
    this.worker = new Worker('vendor/stockfish-19-lite-single.js');
    this.handler = null;
    this.worker.onmessage = (e) => { if (typeof e.data === 'string' && this.handler) this.handler(e.data); };
    this.ready = this.waitFor('uci', 'uciok')
      .then(() => { this.send('setoption name Hash value 32'); return this.waitFor('isready', 'readyok'); });
  }
  send(cmd) { this.worker.postMessage(cmd); }
  waitFor(cmd, token) {
    return new Promise((resolve) => {
      this.handler = (line) => { if (line.startsWith(token)) { this.handler = null; resolve(); } };
      this.send(cmd);
    });
  }
  /** Returns { cp, mate, best, pv } from the side-to-move's point of view. */
  analyse(fen, depth) {
    return new Promise((resolve) => {
      const res = { cp: 0, mate: null, best: null, pv: [] };
      this.handler = (line) => {
        if (line.startsWith('info') && line.includes(' pv ') && !line.includes('bound')) {
          const m = line.match(/score (cp|mate) (-?\d+)/);
          if (m) {
            if (m[1] === 'cp') { res.cp = +m[2]; res.mate = null; } else { res.mate = +m[2]; res.cp = null; }
            res.pv = line.split(' pv ')[1].trim().split(/\s+/);
          }
        } else if (line.startsWith('bestmove')) {
          this.handler = null;
          const b = line.split(/\s+/)[1];
          res.best = b && b !== '(none)' ? b : (res.pv[0] || null);
          resolve(res);
        }
      };
      this.send('position fen ' + fen);
      this.send('go depth ' + depth);
    });
  }
  /** Top lines for a position (needs MultiPV set). Returns [{ cp, mate, pv }] best first, side-to-move's view. */
  analyseMulti(fen, depth) {
    return new Promise((resolve) => {
      const lines = {};
      this.handler = (line) => {
        if (line.startsWith('info') && line.includes(' pv ') && !line.includes('bound')) {
          const k = +(line.match(/multipv (\d+)/) || [0, 1])[1];
          const m = line.match(/score (cp|mate) (-?\d+)/);
          if (m) lines[k] = { cp: m[1] === 'cp' ? +m[2] : null, mate: m[1] === 'mate' ? +m[2] : null, pv: line.split(' pv ')[1].trim().split(/\s+/) };
        } else if (line.startsWith('bestmove')) {
          this.handler = null;
          resolve(Object.keys(lines).sort((a, b) => a - b).map((k) => lines[k]));
        }
      };
      this.send('position fen ' + fen);
      this.send('go depth ' + depth);
    });
  }
  destroy() { this.worker.terminate(); }
}

/* ───────────────────────── Eval helpers ───────────────────────── */

const winFromCp = (cp) => 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);

/** Build a white-point-of-view evaluation object. */
function makeEval(cp, mate, whiteToMove) {
  const s = whiteToMove ? 1 : -1;
  if (mate != null) {
    const m = mate * s;
    return { mate: m, cp: null, win: m > 0 ? 100 : 0, text: (m > 0 ? '+' : '-') + 'M' + Math.abs(m) };
  }
  const c = cp * s;
  const v = c / 100;
  return { mate: null, cp: c, win: winFromCp(c), text: (v > 0 ? '+' : '') + v.toFixed(Math.abs(v) >= 10 ? 0 : 1) };
}
function terminalEval(ch) {
  if (ch.isCheckmate()) {
    const whiteWon = ch.turn() === 'b';
    return { mate: 0, cp: null, win: whiteWon ? 100 : 0, text: whiteWon ? '1-0' : '0-1', over: true };
  }
  return { mate: null, cp: 0, win: 50, text: '½', over: true };
}
const uciOf = (m) => m.from + m.to + (m.promotion || '');
function uciToSan(fen, uci) {
  try {
    return new Chess(fen).move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }).san;
  } catch { return uci; }
}
function pvToSan(fen, pv, max = 6) {
  const ch = new Chess(fen);
  const parts = fen.split(' ');
  let num = +parts[5] || 1, white = parts[1] === 'w';
  const out = [];
  for (const u of pv.slice(0, max)) {
    let mv;
    try { mv = ch.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }); } catch { break; }
    if (white) out.push(num + '. ' + mv.san);
    else { out.push((out.length ? '' : num + '… ') + mv.san); num++; }
    white = !white;
  }
  return out.join(' ');
}

/* ───────────────────────── Game state ───────────────────────── */

let game = null;      // current game
let engine = null;
let runToken = 0;
let cur = 0;          // current ply (0 = start position)
let orient = 'w';
let focus = 'both';

function parseGame(pgn, userColor = null) {
  const ch = new Chess();
  ch.loadPgn(pgn.trim());                       // throws on invalid PGN
  const moves = ch.history({ verbose: true });
  if (!moves.length) throw new Error('No moves found in that PGN.');
  const headers = ch.getHeaders ? ch.getHeaders() : ch.header();
  const fens = [moves[0].before, ...moves.map((m) => m.after)];
  return {
    headers, moves, fens, userColor,
    evals: [], best: [], pvs: [], cls: [], loss: [], legal: [], alts: [],
    done: false,
  };
}

function classify(i) {
  const g = game, m = g.moves[i];
  const e0 = g.evals[i], e1 = g.evals[i + 1];
  const white = m.color === 'w';
  const wb = white ? e0.win : 100 - e0.win;
  const wa = white ? e1.win : 100 - e1.win;
  const loss = Math.max(0, wb - wa);
  g.loss[i] = loss;
  let c;
  if (g.legal[i] === 1) c = 'forced';
  else if (uciOf(m) === g.best[i] || (e1.over && wa === 100)) c = 'best';
  else if (loss <= 2) c = 'excellent';
  else if (loss <= 5) c = 'good';
  else if (loss <= 10) c = 'inaccuracy';
  else if (loss <= 20) c = 'mistake';
  else c = 'blunder';
  // A "miss": the opponent just erred and you failed to punish it (but aren't losing because of it).
  const prev = g.cls[i - 1];
  if ((c === 'mistake' || c === 'blunder') && (prev === 'mistake' || prev === 'blunder') && wa >= 40) c = 'miss';
  g.cls[i] = c;
}

async function runAnalysis(depth) {
  const token = ++runToken;
  const g = game;
  if (engine) engine.destroy();
  engine = new Engine();
  await engine.ready;
  engine.send('ucinewgame');
  const N = g.moves.length;
  for (let p = 0; p <= N; p++) {
    const ch = new Chess(g.fens[p]);
    g.legal[p] = ch.moves().length;
    if (ch.isGameOver() || g.legal[p] === 0) {
      g.evals[p] = terminalEval(ch);
      g.best[p] = null; g.pvs[p] = [];
    } else {
      const r = await engine.analyse(g.fens[p], depth);
      if (token !== runToken) return;
      g.evals[p] = makeEval(r.cp, r.mate, ch.turn() === 'w');
      g.best[p] = r.best; g.pvs[p] = r.pv;
    }
    if (p > 0) classify(p - 1);
    onProgress(p, N);
  }
  g.done = true;
  onProgress(N, N);
}

/* ───────────────────────── Rendering: board ───────────────────────── */

function sqXY(sq) {
  const f = sq.charCodeAt(0) - 97, r = +sq[1] - 1;
  return orient === 'w' ? [f, 7 - r] : [7 - f, r];
}

function renderBoard() {
  const g = game, v = vari;
  $('board').classList.toggle('vari', !!v);
  const rows = (v ? v.fens[v.step] : hoverAlt ? g.fens[cur - 1] : g.fens[cur]).split(' ')[0].split('/');
  const pieces = {};
  rows.forEach((row, ri) => {
    let f = 0;
    for (const c of row) {
      if (/\d/.test(c)) f += +c;
      else { pieces['abcdefgh'[f] + (8 - ri)] = (c === c.toUpperCase() ? 'w' : 'b') + c.toLowerCase(); f++; }
    }
  });
  const last = v ? (v.step > 0 ? v.moves[v.step - 1] : (v.kind === 'punish' ? g.moves[v.i] : null))
    : hoverAlt ? null : cur > 0 ? g.moves[cur - 1] : null;
  const cls = !v && last ? g.cls[cur - 1] : null;
  const tint = v ? '#4aa3e8' : cls ? CLASSES[cls].color : '#f3d95e';

  let html = '';
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    const f = orient === 'w' ? x : 7 - x, r = orient === 'w' ? 7 - y : y;
    const sq = 'abcdefgh'[f] + (r + 1);
    html += `<div class="sq ${(f + r) % 2 ? 'light' : 'dark'}" data-sq="${sq}">`;
    if (last && (sq === last.from || sq === last.to)) html += `<div class="tint" style="background:${tint}"></div>`;
    if (x === 0) html += `<span class="coord rank">${r + 1}</span>`;
    if (y === 7) html += `<span class="coord file">${'abcdefgh'[f]}</span>`;
    if (pieces[sq]) html += `<svg class="piece" viewBox="0 0 40 40"><use href="vendor/pieces-staunty.svg#${pieces[sq]}"/></svg>`;
    if (last && cls && sq === last.to) html += `<div class="badge" style="background:${CLASSES[cls].color}">${CLASSES[cls].sym}</div>`;
    html += '</div>';
  }
  $('squares').innerHTML = html;

  // Slide the moved piece (and the rook when castling) when stepping a single move
  if (slide) {
    const { move, back } = slide;
    slide = null;
    const pairs = [[move.from, move.to]];
    if (/[kq]/.test(move.flags)) {
      const rank = move.from[1];
      pairs.push(move.flags.includes('k') ? ['h' + rank, 'f' + rank] : ['a' + rank, 'd' + rank]);
    }
    for (const [a, b] of pairs) slidePiece(back ? b : a, back ? a : b);
    const badge = $('squares').querySelector('.badge');
    if (badge) badge.classList.add('pop');
  }

  // Arrow for the engine's preferred move when the played move wasn't it
  let arrows = '';
  if (last && cls && g.best[cur - 1] && g.best[cur - 1] !== uciOf(last) && cls !== 'best') {
    arrows = arrowSvg(g.best[cur - 1], '#2fbf8f');
  }
  if (hoverAlt && !v) arrows = arrowSvg(hoverAlt, '#2fbf8f');   // previewing a move from the better-moves list
  $('arrows').innerHTML = arrows;
}

let hoverAlt = null;   // uci of the better move being hovered; board shows the position before the played move
let slide = null;   // { move, back } — set by go() for single-step navigation

function slidePiece(fromSq, toSq) {
  const piece = $('squares').querySelector(`[data-sq="${toSq}"] svg.piece`);
  if (!piece) return;
  const [x1, y1] = sqXY(fromSq), [x2, y2] = sqXY(toSq);
  piece.style.zIndex = 4;
  piece.style.transform = `translate(${(x1 - x2) * 100}%, ${(y1 - y2) * 100}%)`;
  piece.getBoundingClientRect();              // commit the start position
  piece.style.transition = 'transform .22s ease-out';
  piece.style.transform = '';
}

function arrowSvg(uci, color) {
  const [x1, y1] = sqXY(uci.slice(0, 2)).map((v) => v + 0.5);
  const [x2, y2] = sqXY(uci.slice(2, 4)).map((v) => v + 0.5);
  const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 1;
  const ux = dx / len, uy = dy / len, head = 0.38, w = 0.085, hw = 0.22;
  const bx = x2 - ux * head, by = y2 - uy * head;
  const sx = x1 + ux * 0.28, sy = y1 + uy * 0.28;
  const px = -uy, py = ux;
  const pts = [
    [sx + px * w, sy + py * w], [bx + px * w, by + py * w], [bx + px * hw, by + py * hw],
    [x2, y2],
    [bx - px * hw, by - py * hw], [bx - px * w, by - py * w], [sx - px * w, sy - py * w],
  ].map((p) => p.map((v) => v.toFixed(3)).join(',')).join(' ');
  return `<polygon points="${pts}" fill="${color}" opacity="0.88"/>`;
}

function renderEvalBar() {
  const e = vari ? vari.e : game.evals[cur];
  const bar = $('evalbar'), txt = $('evalText');
  bar.classList.toggle('flipped', orient === 'b');
  const win = e ? e.win : 50;
  $('evalWhite').style.height = Math.min(96, Math.max(4, win)) + '%';
  txt.textContent = e ? e.text.replace(/^[+-]/, '') : '…';
  const whiteAhead = win >= 50;
  const whiteAtBottom = orient === 'w';
  txt.className = 'evalbar-text ' + (whiteAhead ? 'white-side ' : '') + (whiteAhead === whiteAtBottom ? 'at-bottom' : 'at-top');
}

function renderPlayers() {
  const h = game.headers;
  const acc = accuracy();
  const row = (color) => {
    const name = (color === 'w' ? h.White : h.Black) || (color === 'w' ? 'White' : 'Black');
    const elo = color === 'w' ? h.WhiteElo : h.BlackElo;
    const a = acc[color];
    return `<span class="pc ${color}"></span>${esc(name)}${elo && elo !== '?' ? ` <span class="elo">(${esc(elo)})</span>` : ''}` +
      (a != null ? `<span class="acc">${a.toFixed(1)} <small>accuracy</small></span>` : '');
  };
  $('playerTop').innerHTML = row(orient === 'w' ? 'b' : 'w');
  $('playerBottom').innerHTML = row(orient);
}

/* ───────────────────────── Rendering: panel ───────────────────────── */

function accuracy() {
  const out = { w: null, b: null };
  for (const color of ['w', 'b']) {
    let sum = 0, n = 0;
    game.moves.forEach((m, i) => {
      if (m.color !== color || game.loss[i] == null) return;
      sum += Math.min(100, Math.max(0, 103.1668 * Math.exp(-0.04354 * game.loss[i]) - 3.1669)); n++;
    });
    if (n) out[color] = sum / n;
  }
  return out;
}

function describe(e) {
  if (e.over) return e.text === '½' ? 'The game is drawn.' : (e.win === 100 ? 'White wins by checkmate.' : 'Black wins by checkmate.');
  if (e.mate != null) return `${e.mate > 0 ? 'White' : 'Black'} has a forced mate in ${Math.abs(e.mate)}.`;
  const a = Math.abs(e.cp), side = e.cp > 0 ? 'White' : 'Black';
  if (a < 30) return 'The position is equal.';
  if (a < 90) return `${side} is slightly better.`;
  if (a < 250) return `${side} is clearly better.`;
  return `${side} is winning.`;
}

function renderCoach() {
  const g = game, el = $('coach');
  if (vari) return renderVariation(el);
  if (cur === 0) {
    const h = g.headers;
    el.style.borderLeftColor = 'var(--line)';
    el.innerHTML = `<h3>${esc(h.White || 'White')} vs ${esc(h.Black || 'Black')}</h3>
      <p>${esc([h.Event, h.Date, h.Result].filter((x) => x && !/^\?+/.test(x)).join(' · '))}</p>
      <p>Step through the game with <b>→</b> / <b>←</b>, or press <b>↓</b> to jump straight to the next mistake.</p>`;
    return;
  }
  const i = cur - 1, m = g.moves[i], c = g.cls[i];
  const moveNo = Math.floor(i / 2) + 1 + (m.color === 'w' ? '.' : '…');
  if (!c) {
    el.style.borderLeftColor = 'var(--line)';
    el.innerHTML = `<h3>${moveNo} ${esc(m.san)}</h3><p>Analysing this move…</p>`;
    return;
  }
  const K = CLASSES[c], e0 = g.evals[i], e1 = g.evals[i + 1];
  const who = m.color === 'w' ? 'White' : 'Black';
  const isBest = g.best[i] === uciOf(m) || !g.best[i];
  const bestSan = g.best[i] ? uciToSan(g.fens[i], g.best[i]) : null;
  const B = bestSan ? `<b class="good">${esc(bestSan)}</b>` : '';
  const S = `<b class="san">${esc(m.san)}</b>`;
  const moverMated = e1.mate != null && !e1.over && (m.color === 'w' ? e1.mate < 0 : e1.mate > 0);
  const wb = m.color === 'w' ? e0.win : 100 - e0.win, wa = m.color === 'w' ? e1.win : 100 - e1.win;

  let text;
  switch (c) {
    case 'best': text = `${S} is the best move in this position.`; break;
    case 'forced': text = `${S} was the only legal move.`; break;
    case 'excellent': text = `${S} is an excellent move.` + (isBest ? '' : ` The engine's top choice was ${B}, but there's hardly any difference.`); break;
    case 'good': text = `${S} is a solid move. ${B} was a little stronger.`; break;
    case 'inaccuracy': text = `${S} is an inaccuracy. ${B} was better.`; break;
    case 'miss': text = `${S} misses a chance. ${who} could have punished the previous move with ${B}.`; break;
    case 'mistake':
      text = `${S} is a mistake` + (wb >= 65 && wa < 55 ? ' that gives away the advantage' : '') + `. Better was ${B}.`; break;
    case 'blunder':
      text = `${S} is a blunder` +
        (moverMated ? ` — it allows a forced checkmate in ${Math.abs(e1.mate)}`
          : wb >= 65 && wa <= 50 ? ' that throws away a winning position'
          : wb >= 40 && wa < 25 ? ' that leaves you in a lost position' : '') +
        `. ${B} was the move.`;
      break;
  }
  let extra = '';
  if (!isBest && ERRORS.has(c)) {
  }
  if (!isBest && c !== 'forced') {
    requestAlts(i);
    extra += altListHtml(i, wa);
  }
  if (!isBest && c !== 'forced' && g.pvs[i]?.length) {
    extra += `<div class="vbtns"><button class="primary small" data-vari="better">▶ What if I had played ${esc(bestSan)}?</button>` +
      (ERRORS.has(c) && g.pvs[i + 1]?.length ? `<button class="small" data-vari="punish">Why is ${esc(m.san)} bad?</button>` : '') + '</div>';
  }
  el.style.borderLeftColor = K.color;
  el.innerHTML = `<h3><span class="dot" style="background:${K.color}">${K.sym}</span>${moveNo} ${esc(m.san)} — ${K.label}
      <span class="evalchip" title="Evaluation after this move">${esc(e1.text)}</span></h3>
    <p>${text}</p><p>${describe(e1)}${ERRORS.has(c) ? ` <span class="hint">(was ${esc(e0.text)})</span>` : ''}</p>${extra}`;
}

/* ───────────────────────── Better-move list ───────────────────────── */

let altEngine = null, altChain = Promise.resolve();

/** Lazily compute the engine's top moves for the position before move i (cached per game). */
function requestAlts(i) {
  const g = game;
  if (g.alts[i] !== undefined) return;
  g.alts[i] = null;                                   // pending
  altChain = altChain.then(async () => {
    if (game !== g) return;
    if (!altEngine) {
      altEngine = new Engine();
      await altEngine.ready;
      altEngine.send('setoption name MultiPV value 6');
    }
    const eng = altEngine;
    const lines = await eng.analyseMulti(g.fens[i], 14);
    if (game !== g) return;
    const white = g.moves[i].color === 'w';
    g.alts[i] = lines.map((l) => {
      const e = makeEval(l.cp, l.mate, white);
      return { uci: l.pv[0], san: uciToSan(g.fens[i], l.pv[0]), e, pv: l.pv, win: white ? e.win : 100 - e.win };
    });
    if (!vari && cur - 1 === i) renderCoach();
  }).catch((err) => console.error(err));
}

function altListHtml(i, wa) {
  const g = game, m = g.moves[i], alts = g.alts[i];
  if (!alts) return '<p class="hint">Looking for better moves…</p>';
  const playedUci = uciOf(m);
  const played = alts.find((a) => a.uci === playedUci);
  const base = played ? played.win : wa;
  let list = alts.filter((a) => a.uci !== playedUci && a.win > base + 0.5).slice(0, 5);
  if (!list.length) return '';
  const top = list[0].win;
  const rows = list.map((a, k) => {
    const loss = top - a.win;
    const key = k === 0 ? 'best' : loss <= 2 ? 'excellent' : loss <= 5 ? 'good' : null;
    const label = key ? CLASSES[key].label.replace(' move', '') : 'Better than ' + m.san;
    const color = key ? CLASSES[key].color : 'var(--c-forced)';
    return `<li data-alt="${alts.indexOf(a)}" title="Show what would have happened">
      <span class="rank" style="background:${color}">${k + 1}</span><b class="san">${esc(a.san)}</b>
      <span class="altlabel" style="color:${color}">${esc(label)}</span><span class="evalchip">${esc(a.e.text)}</span></li>`;
  }).join('');
  return `<p class="althead">Better moves than <b class="san">${esc(m.san)}</b> <span class="hint">(${esc(g.evals[i + 1].text)})</span> — best first, click one to play it out</p><ol class="alts">${rows}</ol>`;
}

/* ───────────────────────── "What if" lines ───────────────────────── */

let vari = null;   // { kind: 'better'|'punish', i, moves, fens, step, evalAt }
const PIECE = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };
const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

function material(fen) {            // white minus black, in pawns
  let s = 0;
  for (const c of fen.split(' ')[0]) {
    const v = VALUE[c.toLowerCase()];
    if (v != null) s += c === c.toLowerCase() ? -v : v;
  }
  return s;
}
function materialWords(n) {
  return { 1: 'a pawn', 2: 'two pawns', 3: 'a piece', 4: 'a piece and a pawn', 5: 'a rook', 6: 'two pieces', 8: 'a rook and a piece', 9: 'a queen' }[n] || `${n} points of material`;
}
function describeMove(m) {
  let s;
  if (m.flags.includes('k')) s = 'castles kingside, tucking the king away';
  else if (m.flags.includes('q')) s = 'castles queenside';
  else if (m.captured) s = `the ${PIECE[m.piece]} takes the ${PIECE[m.captured]} on ${m.to}`;
  else s = `the ${PIECE[m.piece]} goes to ${m.to}`;
  if (m.promotion) s += ` and promotes to a ${PIECE[m.promotion]}`;
  if (m.san.endsWith('#')) s += ' — checkmate';
  else if (m.san.endsWith('+')) s += ', giving check';
  return s;
}
/** "You" / "Your opponent" when we know who the user is, otherwise "White" / "Black". */
function actor(color) {
  if (game.userColor) return color === game.userColor ? 'You' : 'Your opponent';
  return color === 'w' ? 'White' : 'Black';
}

function startVariation(kind, alt = null) {
  const g = game, i = cur - 1;
  const from = kind === 'better' ? i : i + 1;        // position index the line starts from
  const pv = alt ? alt.pv : (g.pvs[from] || []);
  const ch = new Chess(g.fens[from]);
  const moves = [], fens = [g.fens[from]];
  for (let k = 0; k < pv.length; k++) {
    // show ~8 half-moves, but don't stop in the middle of an exchange
    if (k >= 8 && !(moves[k - 1].captured || moves[k - 1].san.includes('+'))) break;
    if (k >= 14) break;
    try { moves.push(ch.move({ from: pv[k].slice(0, 2), to: pv[k].slice(2, 4), promotion: pv[k][4] })); } catch { break; }
    fens.push(ch.fen());
  }
  if (!moves.length) return;
  vari = { kind, i, moves, fens, step: 1, e: alt ? alt.e : g.evals[from] };
  slide = kind === 'punish' ? { move: moves[0], back: false } : null;
  renderAll();
  slide = null;
}
function variStep(d) {
  const v = vari, to = Math.max(0, Math.min(v.moves.length, v.step + d));
  if (to === v.step) return;
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  slide = reduce || Math.abs(to - v.step) !== 1 ? null
    : to > v.step ? { move: v.moves[to - 1], back: false } : { move: v.moves[to], back: true };
  v.step = to;
  renderAll();
  slide = null;
}
function exitVariation() { vari = null; renderAll(); }

function renderVariation(el) {
  const g = game, v = vari, played = g.moves[v.i];
  const hero = played.color;                         // the side whose move is being reviewed
  const better = v.kind === 'better';
  const e0 = better ? v.e : g.evals[v.i], e1 = g.evals[v.i + 1];
  const heroName = actor(hero), you = heroName === 'You';
  const bestSan = v.kind === 'better' ? v.moves[0].san : uciToSan(g.fens[v.i], g.best[v.i]);

  const steps = v.moves.map((m, k) => {
    const a = actor(m.color), isYou = a === 'You', mine = m.color === hero;
    let lead;
    if (better && k === 0) lead = `${a} ${isYou ? 'play' : 'plays'}`;
    else if (!better && k === 0) lead = `${a} ${isYou ? 'punish' : 'punishes'} it with`;
    else if (better) lead = mine ? `${a} ${isYou ? 'continue' : 'continues'} with` : `${a} would most likely reply`;
    else lead = mine ? `${a} would probably try` : `${a} ${isYou ? 'follow' : 'follows'} up with`;
    return `<li class="${k + 1 === v.step ? 'cur' : ''}" data-vstep="${k + 1}">${lead} <b class="san">${esc(m.san)}</b>
      <span class="hint">— ${describeMove(m)}</span></li>`;
  }).join('');

  // Material swing over the line, from the reviewed player's point of view
  const sign = hero === 'w' ? 1 : -1;
  const delta = (material(v.fens[v.fens.length - 1]) - material(g.fens[v.i])) * sign;
  const lastMove = v.moves[v.moves.length - 1];
  let verdict;
  if (lastMove.san.endsWith('#')) {
    verdict = lastMove.color === hero ? `This line ends in checkmate for ${you ? 'you' : heroName}.` : `This line ends with ${you ? 'you' : heroName} getting checkmated.`;
  } else if (!better && delta >= 0) {
    verdict = `${you ? 'You are' : heroName + ' is'} not behind on material at this point, but the pressure doesn't stop here — the engine still rates the position ${esc(e1.text)}.`;
  } else if (delta > 0) {
    verdict = `By the end of this line ${you ? 'you have' : heroName + ' has'} won ${materialWords(delta)}.`;
  } else if (delta < 0) {
    verdict = better
      ? `${you ? 'You give' : heroName + ' gives'} up ${materialWords(-delta)} here, but the engine judges the resulting position as better.`
      : `By the end of this line ${you ? 'you have' : heroName + ' has'} lost ${materialWords(-delta)}.`;
  } else {
    verdict = better
      ? `No material changes hands — the gain is positional: better piece placement and fewer problems to solve.`
      : `Material stays level, but ${you ? 'your' : heroName + "'s"} position has become harder to play.`;
  }
  const compare = better
    ? `<p>With <b class="good">${esc(bestSan)}</b> the engine's verdict is <b>${esc(e0.text)}</b>. ${describe(e0)}
        After the game move <b class="san">${esc(played.san)}</b> it became <b>${esc(e1.text)}</b>. ${describe(e1)}</p>`
    : `<p>Before <b class="san">${esc(played.san)}</b> the engine's verdict was <b>${esc(e0.text)}</b>; after it, <b>${esc(e1.text)}</b>. ${describe(e1)}</p>`;
  const otherOk = better ? g.pvs[v.i + 1]?.length : g.pvs[v.i]?.length && g.best[v.i] !== uciOf(played);

  el.style.borderLeftColor = '#4aa3e8';
  el.innerHTML = `<h3><span class="dot" style="background:#4aa3e8">↳</span>
      ${better ? `What if ${you ? 'you' : heroName} had played ${esc(bestSan)}?` : `Why ${esc(played.san)} is a problem`}</h3>
    <p class="hint">${better ? 'This is the path the game could have taken.' : 'This is the best way to answer the move that was played.'} Step through with ← → or click a line.</p>
    <ol class="vsteps">${steps}</ol>
    <p>${verdict}</p>${compare}
    <div class="vbtns">
      <button class="small" data-vnav="-1">◀</button><button class="small" data-vnav="1">▶</button>
      ${otherOk ? `<button class="small" data-vari="${better ? 'punish' : 'better'}">${better ? `Why is ${esc(played.san)} bad?` : `What if ${esc(bestSan)}?`}</button>` : ''}
      <button class="small" data-vexit>← Back to the game</button>
    </div>`;
}

function buildMoveList() {
  const g = game;
  let html = '';
  const startsBlack = g.moves[0].color === 'b';
  const startNo = +g.fens[0].split(' ')[5] || 1;
  g.moves.forEach((m, i) => {
    const k = i + (startsBlack ? 1 : 0);
    if (k % 2 === 0 || i === 0) html += `<div class="num">${startNo + Math.floor(k / 2)}.</div>`;
    if (i === 0 && startsBlack) html += '<div></div>';
    html += `<div class="mv" data-ply="${i + 1}"><i></i>${esc(m.san)}<span class="tag"></span></div>`;
  });
  $('moves').innerHTML = html;
}

function paintMoveList() {
  const g = game;
  $('moves').querySelectorAll('.mv').forEach((el) => {
    const ply = +el.dataset.ply, c = g.cls[ply - 1];
    el.classList.toggle('cur', ply === cur);
    if (c) {
      el.firstChild.style.background = CLASSES[c].color;
      const tag = el.lastChild;
      if (ERRORS.has(c)) { tag.textContent = CLASSES[c].sym; tag.style.color = CLASSES[c].color; }
    }
  });
  const curEl = $('moves').querySelector('.mv.cur');
  if (curEl) {
    const box = $('moves');
    const top = curEl.offsetTop - box.offsetTop;
    if (top < box.scrollTop || top + curEl.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = top - box.clientHeight / 2;
  } else $('moves').scrollTop = 0;
}

function renderGraph() {
  const g = game, N = g.moves.length;
  const known = g.evals.length;
  let d = '';
  if (known > 0) {
    d = 'M0,100';
    for (let p = 0; p < known; p++) d += ` L${((p / N) * 100).toFixed(2)},${(100 - g.evals[p].win).toFixed(2)}`;
    d += ` L${(((known - 1) / N) * 100).toFixed(2)},100 Z`;
  }
  $('graphSvg').innerHTML = `<path d="${d}" fill="#eef1f5"/><line x1="0" y1="50" x2="100" y2="50" stroke="#8892a0" stroke-width="0.6" vector-effect="non-scaling-stroke"/>`;
  let dots = '';
  g.cls.forEach((c, i) => {
    if (c === 'mistake' || c === 'blunder' || c === 'miss') {
      dots += `<span class="gdot" style="left:${((i + 1) / N) * 100}%;top:${100 - g.evals[i + 1].win}%;background:${CLASSES[c].color}"></span>`;
    }
  });
  $('graphDots').innerHTML = dots;
  $('graphCursor').style.left = `calc(${(cur / N) * 100}% - 1px)`;
}

function renderSummary() {
  const g = game;
  const count = { w: {}, b: {} };
  g.cls.forEach((c, i) => { if (c) count[g.moves[i].color][c] = (count[g.moves[i].color][c] || 0) + 1; });
  const acc = accuracy();
  const cell = (color, k) => {
    const n = count[color][k] || 0;
    return `<td class="n ${n ? '' : 'zero'}" data-color="${color}" data-cls="${k}" ${n ? 'title="Jump to next"' : ''} style="${n ? `color:${CLASSES[k].color}` : ''}">${n}</td>`;
  };
  $('summary').innerHTML =
    `<tr><th></th><th>White</th><th>Black</th></tr>
     <tr class="accrow"><td class="lbl hint">Accuracy</td><td>${acc.w != null ? acc.w.toFixed(1) : '–'}</td><td>${acc.b != null ? acc.b.toFixed(1) : '–'}</td></tr>` +
    SUMMARY_ORDER.map((k) =>
      `<tr><td class="lbl"><span class="dot" style="background:${CLASSES[k].color}">${CLASSES[k].sym}</span>${CLASSES[k].label}</td>${cell('w', k)}${cell('b', k)}</tr>`).join('');
}

function renderAll() {
  renderBoard(); renderEvalBar(); renderPlayers(); renderCoach(); paintMoveList(); renderGraph();
}

function onProgress(p, N) {
  if (!game) return;
  const pr = $('progress');
  pr.classList.toggle('done', game.done);
  $('progressBar').style.width = ((p + 1) / (N + 1)) * 100 + '%';
  $('progressText').textContent = `Analysing move ${Math.min(N, p + 1)} of ${N}…`;
  renderSummary();
  // Cheap partial refresh; full refresh if the current ply was just resolved
  if (p === cur || p === cur - 1 || game.done) renderAll(); else { paintMoveList(); renderGraph(); renderPlayers(); }
}

/* ───────────────────────── Navigation ───────────────────────── */

function go(ply) {
  vari = null; hoverAlt = null;
  const prev = cur;
  cur = Math.max(0, Math.min(game.moves.length, ply));
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  slide = reduce ? null
    : cur === prev + 1 ? { move: game.moves[cur - 1], back: false }
    : cur === prev - 1 ? { move: game.moves[cur], back: true }
    : null;
  renderAll();
  slide = null;
}
function jumpError(dir, filter) {
  const g = game;
  const ok = filter || ((i) => ERRORS.has(g.cls[i]) && g.cls[i] !== 'inaccuracy' && (focus === 'both' || g.moves[i].color === focus));
  // Prefer mistakes/blunders/misses; fall back to inaccuracies if there are none at all in that direction
  const scan = (pred) => {
    for (let i = cur - 1 + dir; i >= 0 && i < g.moves.length; i += dir) if (pred(i)) return i;
    return -1;
  };
  let i = scan(ok);
  if (i < 0 && !filter) i = scan((j) => ERRORS.has(g.cls[j]) && (focus === 'both' || g.moves[j].color === focus));
  if (i >= 0) go(i + 1);
}
function setFocus(f) {
  focus = f;
  $('focusSeg').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.focus === f));
}

document.querySelector('.controls').addEventListener('click', (e) => {
  const a = e.target.closest('button')?.dataset.nav;
  if (!a || !game) return;
  if (vari && (a === 'prev' || a === 'next')) variStep(a === 'next' ? 1 : -1);
  else if (a === 'start') go(0);
  else if (a === 'prev') go(cur - 1);
  else if (a === 'next') go(cur + 1);
  else if (a === 'end') go(game.moves.length);
  else if (a === 'prevErr') jumpError(-1);
  else if (a === 'nextErr') jumpError(1);
  else if (a === 'flip') { orient = orient === 'w' ? 'b' : 'w'; renderAll(); }
});
document.addEventListener('keydown', (e) => {
  if (!game || $('review').hidden || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
  const k = e.key;
  if (vari && k === 'Escape') exitVariation();
  else if (vari && (k === 'ArrowLeft' || k === 'ArrowRight')) variStep(k === 'ArrowRight' ? 1 : -1);
  else if (k === 'ArrowLeft') go(cur - 1);
  else if (k === 'ArrowRight') go(cur + 1);
  else if (k === 'ArrowUp') jumpError(-1);
  else if (k === 'ArrowDown') jumpError(1);
  else if (k === 'Home') go(0);
  else if (k === 'End') go(game.moves.length);
  else if (k === 'f' || k === 'F') { orient = orient === 'w' ? 'b' : 'w'; renderAll(); }
  else return;
  e.preventDefault();
});
$('coach').addEventListener('click', (e) => {
  const t = e.target.closest('[data-vari],[data-vstep],[data-vnav],[data-vexit],[data-alt]');
  if (!t || !game) return;
  if (t.dataset.alt) { hoverAlt = null; return startVariation('better', game.alts[cur - 1][+t.dataset.alt]); }
  if (t.dataset.vari) { vari = null; startVariation(t.dataset.vari); }
  else if (t.dataset.vstep) variStep(+t.dataset.vstep - vari.step);
  else if (t.dataset.vnav) variStep(+t.dataset.vnav);
  else exitVariation();
});
function setHoverAlt(uci) {
  if (uci === hoverAlt || vari || !game) return;
  hoverAlt = uci;
  renderBoard();
}
$('coach').addEventListener('mouseover', (e) => {
  const li = e.target.closest('[data-alt]');
  if (li && game?.alts[cur - 1]) setHoverAlt(game.alts[cur - 1][+li.dataset.alt].uci);
  else if (!e.target.closest('.alts')) setHoverAlt(null);   // keep the preview until the pointer leaves the list itself
});
$('coach').addEventListener('mouseleave', () => setHoverAlt(null));
$('moves').addEventListener('click', (e) => { const el = e.target.closest('.mv'); if (el) go(+el.dataset.ply); });
$('graph').addEventListener('click', (e) => {
  const r = $('graph').getBoundingClientRect();
  go(Math.round(((e.clientX - r.left) / r.width) * game.moves.length));
});
$('focusSeg').addEventListener('click', (e) => { const f = e.target.dataset.focus; if (f) setFocus(f); });
$('summary').addEventListener('click', (e) => {
  const td = e.target.closest('td.n');
  if (!td || td.classList.contains('zero')) return;
  const { color, cls } = td.dataset;
  const pred = (i) => game.cls[i] === cls && game.moves[i].color === color;
  const before = cur;
  jumpError(1, pred);
  if (cur === before) { cur = 0; jumpError(1, pred); }   // wrap around
});

/* ───────────────────────── Import ───────────────────────── */

function startReview(pgn, userColor = null) {
  const parsed = parseGame(pgn, userColor);   // throws before touching state if the PGN is bad
  vari = null; hoverAlt = null; slide = null;
  game = parsed;
  cur = 0;
  orient = userColor || 'w';
  setFocus(userColor || 'both');
  $('import').hidden = true; $('review').hidden = false; $('newGame').hidden = false;
  $('progress').classList.remove('done');
  buildMoveList(); renderSummary(); renderAll();
  window.scrollTo(0, 0);
  runAnalysis(+$('depth').value).catch((err) => {
    console.error(err);
    $('progressText').textContent = 'Engine failed to start: ' + err.message;
  });
}

$('newGame').addEventListener('click', () => {
  runToken++; if (engine) { engine.destroy(); engine = null; }
  if (altEngine) { altEngine.destroy(); altEngine = null; altChain = Promise.resolve(); }
  game = null; vari = null; hoverAlt = null;
  $('review').hidden = true; $('import').hidden = false; $('newGame').hidden = true;
});

document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => {
  document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x === t));
  $('tab-find').hidden = t.dataset.tab !== 'find';
  $('tab-paste').hidden = t.dataset.tab !== 'paste';
}));

function setStatus(id, msg, err = false) { const el = $(id); el.textContent = msg; el.classList.toggle('err', err); }

/* ── Paste PGN / link ── */
async function reviewPasted() {
  const text = $('pgn').value.trim();
  if (!text) return setStatus('pasteStatus', 'Paste a PGN or a Lichess game link first.', true);
  try {
    const li = text.match(/^https?:\/\/(?:www\.)?lichess\.org\/(\w{8})/);
    if (li) {
      setStatus('pasteStatus', 'Fetching game from Lichess…');
      const r = await fetch(`https://lichess.org/game/export/${li[1]}?clocks=false&evals=false`, { headers: { Accept: 'application/x-chess-pgn' } });
      if (!r.ok) throw new Error('Could not load that Lichess game.');
      setStatus('pasteStatus', '');
      return startReview(await r.text());
    }
    if (/^https?:\/\/(?:www\.)?chess\.com\//.test(text)) {
      throw new Error('Chess.com game links can\'t be loaded directly. Use "Find my games" with your username instead, or paste the PGN (Share → PGN).');
    }
    setStatus('pasteStatus', '');
    startReview(text);
  } catch (err) {
    setStatus('pasteStatus', /Invalid|Expected|pars/i.test(err.message) ? 'That doesn\'t look like a valid PGN: ' + err.message : err.message, true);
  }
}
$('pasteGo').addEventListener('click', reviewPasted);
const ta = $('pgn');
ta.addEventListener('dragover', (e) => { e.preventDefault(); ta.classList.add('drag'); });
ta.addEventListener('dragleave', () => ta.classList.remove('drag'));
ta.addEventListener('drop', async (e) => {
  e.preventDefault(); ta.classList.remove('drag');
  const f = e.dataTransfer.files[0];
  if (f) ta.value = await f.text();
});
$('example').addEventListener('click', () => startReview(EXAMPLE_PGN));

/* ── Find games by username ── */
const DRAWS = new Set(['agreed', 'repetition', 'stalemate', 'insufficient', '50move', 'timevsinsufficient']);

async function fetchChessCom(user) {
  const base = `https://api.chess.com/pub/player/${encodeURIComponent(user.toLowerCase())}/games/archives`;
  const r = await fetch(base);
  if (r.status === 404) throw new Error(`No Chess.com player called "${user}".`);
  if (!r.ok) throw new Error('Chess.com did not respond. Try again in a moment.');
  const { archives = [] } = await r.json();
  let games = [];
  for (const url of archives.slice(-3).reverse()) {
    const m = await (await fetch(url)).json();
    games = games.concat((m.games || []).reverse());
    if (games.length >= 30) break;
  }
  return games.filter((g) => g.rules === 'chess' && g.pgn).slice(0, 40).map((g) => {
    const isWhite = g.white.username.toLowerCase() === user.toLowerCase();
    const me = isWhite ? g.white : g.black, opp = isWhite ? g.black : g.white;
    return {
      pgn: g.pgn, color: isWhite ? 'w' : 'b',
      opp: opp.username, oppElo: opp.rating,
      result: me.result === 'win' ? 'win' : DRAWS.has(me.result) ? 'draw' : 'loss',
      kind: g.time_class, date: new Date(g.end_time * 1000),
      moves: (g.pgn.match(/\d+\.\s/g) || []).length,
    };
  });
}

async function fetchLichess(user) {
  const r = await fetch(`https://lichess.org/api/games/user/${encodeURIComponent(user)}?max=30&pgnInJson=true&clocks=false`, { headers: { Accept: 'application/x-ndjson' } });
  if (r.status === 404) throw new Error(`No Lichess player called "${user}".`);
  if (!r.ok) throw new Error('Lichess did not respond. Try again in a moment.');
  const rows = (await r.text()).trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  return rows.filter((g) => g.variant === 'standard' && g.pgn).map((g) => {
    const isWhite = (g.players.white.user?.name || '').toLowerCase() === user.toLowerCase();
    const opp = isWhite ? g.players.black : g.players.white;
    return {
      pgn: g.pgn, color: isWhite ? 'w' : 'b',
      opp: opp.user?.name || (opp.aiLevel ? `Stockfish level ${opp.aiLevel}` : 'Anonymous'), oppElo: opp.rating,
      result: !g.winner ? 'draw' : (g.winner === 'white') === isWhite ? 'win' : 'loss',
      kind: g.speed, date: new Date(g.lastMoveAt || g.createdAt),
      moves: Math.ceil((g.moves || '').split(' ').filter(Boolean).length / 2),
    };
  });
}

let listed = [], findReq = 0;
/** Drop the shown games so a list for one player can never be clicked after the name changed. */
function clearGameList() {
  findReq++;
  listed = [];
  $('gameList').innerHTML = '';
  setStatus('findStatus', '');
}
$('username').addEventListener('input', clearGameList);
$('site').addEventListener('change', clearGameList);
$('findForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const user = $('username').value.trim(), site = $('site').value;
  if (!user) return;
  clearGameList();
  const req = findReq;
  setStatus('findStatus', 'Looking up recent games…');
  try {
    const found = await (site === 'chesscom' ? fetchChessCom(user) : fetchLichess(user));
    if (req !== findReq) return;                  // a newer search (or an edited name) replaced this one
    listed = found;
    try { localStorage.setItem('mr-user', JSON.stringify({ user, site })); } catch {}
    if (!listed.length) return setStatus('findStatus', 'No recent standard games found for that player.');
    setStatus('findStatus', `${listed.length} most recent games — pick one to review:`);
    $('gameList').innerHTML = listed.map((g, i) => `
      <button class="game" data-i="${i}">
        <span class="res ${g.result}">${g.result === 'win' ? 'W' : g.result === 'loss' ? 'L' : 'D'}</span>
        <span><span class="who"><span class="pc ${g.color}"></span>vs ${esc(g.opp)}</span>${g.oppElo ? ` <span class="meta">(${g.oppElo})</span>` : ''}</span>
        <span class="meta">${esc(g.kind)} · ${g.moves} moves · ${g.date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}</span>
      </button>`).join('');
  } catch (err) {
    if (req !== findReq) return;
    setStatus('findStatus', err instanceof TypeError ? 'Network error — check your connection and try again.' : err.message, true);
  }
});
$('gameList').addEventListener('click', (e) => {
  const b = e.target.closest('.game');
  if (!b) return;
  const g = listed[+b.dataset.i];
  try { startReview(g.pgn, g.color); } catch (err) { setStatus('findStatus', 'Could not read that game: ' + err.message, true); }
});
try {
  const saved = JSON.parse(localStorage.getItem('mr-user') || 'null');
  if (saved) { $('username').value = saved.user; $('site').value = saved.site; }
} catch {}
