// Offline simulator: runs the userscript's own search (bestMove) on random
// 7-bag games and reports how well it stacks.
//   node sim.js [pieces=2000] [seeds=3] [jsonWeightOverrides]
const fs = require('fs');
const path = require('path');

// --- minimal browser stubs so the userscript can load in Node ---
global.HTMLCanvasElement = function () {};
HTMLCanvasElement.prototype.getContext = function () {};
global.window = { addEventListener() {} };
global.document = { addEventListener() {}, getElementById() { return null; }, body: null };
global.KeyboardEvent = function () {};
const src = fs.readFileSync(path.join(__dirname, 'tetris-bot.user.js'), 'utf8');
const quietLog = console.log; console.log = () => {};
new Function(src)();
console.log = quietLog;
const bot = window.__tbot;

const PIECES = ['I', 'J', 'L', 'O', 'S', 'T', 'Z'];
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
function bagGen(rand) {
  let bag = [];
  return () => { if (!bag.length) { bag = PIECES.slice(); for (let i = bag.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [bag[i], bag[j]] = [bag[j], bag[i]]; } } return bag.pop(); };
}
const W = 10, H = 20;
const empty = () => Array.from({ length: H }, () => new Array(W).fill(0));
function holes(b) { let n = 0; for (let x = 0; x < W; x++) { let seen = false; for (let y = 0; y < H; y++) { if (b[y][x]) seen = true; else if (seen) n++; } } return n; }
function maxH(b) { for (let y = 0; y < H; y++) if (b[y].some(v => v)) return H - y; return 0; }

// Real-game stress: start from a messy board and misplace some moves.
const NOISE = +(process.env.NOISE || 0);        // chance a move lands 1 column off
const MESSY = +(process.env.MESSY || 0);        // rows of random junk (with gaps/shafts) at start
const GARBAGE_EVERY = +(process.env.GARBAGE_EVERY || 0); // add rows every N pieces
const GARBAGE_ROWS = +(process.env.GARBAGE_ROWS || 1);

function messyBoard(rand, rows) {
  const b = empty();
  const shaft = Math.floor(rand() * 9);
  for (let i = 0; i < rows; i++) {
    const y = H - 1 - i;
    for (let x = 0; x < W; x++) b[y][x] = (x === shaft || x === 9 || rand() < 0.15) ? 0 : 1;
  }
  return b;
}

function landOffBy(board, m, dx) {
  // re-drop the same piece/rotation one column over, if it fits
  const cells = bot.SHAPES[m.piece][m.rot];
  const bx = m.bx + dx;
  const fits = (by) => cells.every(([cx, cy]) => { const x = bx + cx, y = by + cy; return x >= 0 && x < W && y < H && (y < 0 || !board[y][x]); });
  if (!fits(-2)) return null;
  let by = -2; while (fits(by + 1)) by++;
  const nb = board.map(r => r.slice());
  for (const [cx, cy] of cells) { if (by + cy < 0) return null; nb[by + cy][bx + cx] = 1; }
  const kept = nb.filter(r => r.some(v => !v)); const lines = H - kept.length;
  while (kept.length < H) kept.unshift(new Array(W).fill(0));
  return { board: kept, lines };
}

function run(pieces, seed) {
  const rand = rng(seed * 31 + 7);
  const next = bagGen(rng(seed));
  let board = MESSY ? messyBoard(rand, MESSY) : empty(), hold = null, cur = next(), queue = [next(), next(), next(), next(), next()];
  const hist = []; let shown = 0;
  const r = { pieces: 0, quads: 0, burnEvents: 0, burnLines: 0, topouts: 0, maxHeight: 0, holeMoves: 0, tspins: 0, tucks: 0, garbageRows: 0, ms: 0 };
  for (let i = 0; i < pieces; i++) {
    const t0 = process.hrtime.bigint();
    // Instant's Tetris-only search; PC=1 adds the perfect-clear hunt.
    const m = bot.bestMove(board, cur, hold, queue, true, null, 0, false, process.env.PC ? null : 'tetris');
    r.ms += Number(process.hrtime.bigint() - t0) / 1e6;
    if (!m) { r.topouts++; board = empty(); continue; }
    const hb = holes(board);
    if (NOISE && rand() < NOISE) {
      const off = landOffBy(board, m, rand() < 0.5 ? -1 : 1);
      if (off) { m.board = off.board; m.lines = off.lines; }
    }
    board = m.board;
    // A deterministic stress model, not a simulation of versus attack rules.
    if (GARBAGE_EVERY > 0 && (i + 1) % GARBAGE_EVERY === 0) {
      const gap = Math.floor(rand() * W);
      for (let j = 0; j < GARBAGE_ROWS; j++) {
        if (board[0].some(Boolean)) { r.topouts++; board = empty(); break; }
        board.shift(); board.push(Array.from({ length: W }, (_, x) => x === gap ? 0 : 1));
        r.garbageRows++;
      }
    }
    if (holes(board) > hb) r.holeMoves++;
    if (m.spin === 2 && m.lines) r.tspins++;
    if (m.path && m.path.some(s => s[0] === 'soft')) r.tucks++;
    if (m.lines === 4) r.quads++; else if (m.lines) { r.burnEvents++; r.burnLines += m.lines; }
    // advance pieces like the real game
    hold = m.holdAfter;
    const k = 1 + m.qUsed;
    for (let j = 0; j < k; j++) { const p = queue.shift(); queue.push(next()); if (j === k - 1) cur = p; }
    hist.push(board.map(r => r.map(v => v ? '#' : '.').join('')).join('\n') + `\n(${m.piece} rot${m.rot} bx${m.bx} lines${m.lines} hold:${hold} cur:${cur})`);
    if (hist.length > 12) hist.shift();
    if (board[0].some(v => v) || board[1].some(v => v)) {
      r.topouts++;
      if (process.env.DEBUG && !shown++) console.log(hist.filter((_, i) => i % 3 === 0 || i === hist.length - 1).join('\n\n'));
      board = empty();
    }
    r.maxHeight = Math.max(r.maxHeight, maxH(board));
    r.pieces++;
  }
  return r;
}

const pieces = +process.argv[2] || 2000, seeds = +process.argv[3] || 3;
if (process.argv[4]) { const o = JSON.parse(process.argv[4]); for (const k of ['depth', 'beam', 'well']) if (k in o) { bot.CFG[k] = o[k]; delete o[k]; } Object.assign(bot.CFG.w, o); }
const tot = { pieces: 0, quads: 0, burnEvents: 0, burnLines: 0, topouts: 0, maxHeight: 0, holeMoves: 0, tspins: 0, tucks: 0, garbageRows: 0, ms: 0 };
for (let s = 1; s <= seeds; s++) {
  const r = run(pieces, s * 7919);
  for (const k in tot) tot[k] = k === 'maxHeight' ? Math.max(tot[k], r[k]) : tot[k] + r[k];
  console.log(`seed ${s}:`, JSON.stringify(r, (k, v) => typeof v === 'number' ? Math.round(v * 10) / 10 : v));
}
const lines = tot.quads * 4 + tot.burnLines;
console.log(`TOTAL: ${tot.pieces} pcs, quads ${tot.quads}, burn events ${tot.burnEvents}, quad share of lines ${(100 * tot.quads * 4 / Math.max(1, lines)).toFixed(1)}%, ` +
  `line efficiency ${(100 * lines * 10 / (tot.pieces * 4)).toFixed(1)}%, topouts ${tot.topouts}, hole-making moves ${tot.holeMoves}, max height ${tot.maxHeight}, T-spins ${tot.tspins}, soft-drop moves ${tot.tucks}, ${(tot.ms / tot.pieces).toFixed(1)} ms/move`);
