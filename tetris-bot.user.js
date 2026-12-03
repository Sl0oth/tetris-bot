// ==UserScript==
// @name         TETR.IO Zen Bot
// @namespace    tetris-bot
// @version      0.7
// @description  Plays TETR.IO zen mode for score: clean (hole-free) stacking with a right-side well, Tetris clears, hold + 2-piece lookahead. Toggle with F8.
// @match        https://tetr.io/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  // ---------------------------------------------------------------------------
  // 1. Keep the WebGL drawing buffer so the canvas can be read back.
  //    Must run before the game creates its context (hence document-start).
  // ---------------------------------------------------------------------------
  const origGetContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, attrs) {
    if (type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl') {
      attrs = Object.assign({}, attrs, { preserveDrawingBuffer: true });
    }
    return origGetContext.call(this, type, attrs);
  };

  // ---------------------------------------------------------------------------
  // Config
  // ---------------------------------------------------------------------------
  const CFG = {
    toggleKey: 'F8',
    keyHoldMs: 20,      // how long each key is held down (>= 1 frame or inputs get eaten)
    keyGapMs: 20,       // gap between key presses
    shiftTimeoutMs: 1500,
    // TETR.IO default controls
    keys: {
      left:  { key: 'ArrowLeft',  code: 'ArrowLeft',  keyCode: 37 },
      right: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
      cw:    { key: 'ArrowUp',    code: 'ArrowUp',    keyCode: 38 },
      ccw:   { key: 'z',          code: 'KeyZ',       keyCode: 90 },
      hold:  { key: 'c',          code: 'KeyC',       keyCode: 67 },
      drop:  { key: ' ',          code: 'Space',      keyCode: 32 },
    },
    well: 9,            // column kept open for Tetrises
    depth: 6,           // pieces searched ahead (current + queue)
    beam: 40,           // positions kept per search level
    // evaluation weights
    w: {
      hole: -400,         // per empty cell with a block above it
      holeRow: -100,      // per row containing a hole
      covered: -20,       // per block sitting above a hole
      wellBlock: -300,    // per block in the well column
      ready: 6,           // per row that is full except the well (Tetris ready)
      bump: -4,           // per unit of height difference (cols outside the well)
      bump2: -1,          // ...plus this times its square (cliffs are worse)
      deepWell: -40,      // per row of depth past 2 of a 1-wide gap outside the well
      deepWell2: 0,       // ...plus this times that depth squared
      height: -1,         // per cell of aggregate height
      tall: -4,           // times (max height - tallFrom)^2
      tallFrom: 10,
      tetris: 400,
      burn: -3000,        // clearing 1-3 lines: only Tetrises allowed...
      dig: -50,           // ...unless it removes holes (per line) once there are
      digFrom: 1,         //    this many rows with holes...
      burnOk: 15,         // ...or the stack is about to top out
      burnOkFrom: 12,
      holdI: 25,          // keeping an I in hold
    },
  };

  // ---------------------------------------------------------------------------
  // Pieces (SRS). Cells are [x, y] inside the rotation box; box spawns at col 3.
  // ---------------------------------------------------------------------------
  const SHAPES = {
    I: [[[0,1],[1,1],[2,1],[3,1]], [[2,0],[2,1],[2,2],[2,3]], [[0,2],[1,2],[2,2],[3,2]], [[1,0],[1,1],[1,2],[1,3]]],
    J: [[[0,0],[0,1],[1,1],[2,1]], [[1,0],[2,0],[1,1],[1,2]], [[0,1],[1,1],[2,1],[2,2]], [[1,0],[1,1],[0,2],[1,2]]],
    L: [[[2,0],[0,1],[1,1],[2,1]], [[1,0],[1,1],[1,2],[2,2]], [[0,1],[1,1],[2,1],[0,2]], [[0,0],[1,0],[1,1],[1,2]]],
    O: [[[1,0],[2,0],[1,1],[2,1]]],
    S: [[[1,0],[2,0],[0,1],[1,1]], [[1,0],[1,1],[2,1],[2,2]], [[1,1],[2,1],[0,2],[1,2]], [[0,0],[0,1],[1,1],[1,2]]],
    T: [[[1,0],[0,1],[1,1],[2,1]], [[1,0],[1,1],[2,1],[1,2]], [[0,1],[1,1],[2,1],[1,2]], [[1,0],[0,1],[1,1],[1,2]]],
    Z: [[[0,0],[1,0],[1,1],[2,1]], [[2,0],[1,1],[2,1],[1,2]], [[0,1],[1,1],[1,2],[2,2]], [[1,0],[0,1],[1,1],[0,2]]],
  };
  const SPAWN_X = 3, SPAWN_Y = -2;
  const HUES = { Z: 357, L: 23, O: 48, S: 83, I: 158, J: 251, T: 306 };
  const W = 10, H = 20;

  // ---------------------------------------------------------------------------
  // Screen reading
  // ---------------------------------------------------------------------------
  let off = null, offCtx = null, geo = null, frame = null;

  function grabFrame() {
    const src = document.getElementById('pixi');
    if (!src || !src.width) return false;
    if (!off) { off = document.createElement('canvas'); offCtx = off.getContext('2d', { willReadFrequently: true }); }
    if (off.width !== src.width || off.height !== src.height) { off.width = src.width; off.height = src.height; geo = null; baseGeo = null; trustedCell = null; }
    offCtx.clearRect(0, 0, off.width, off.height);
    offCtx.drawImage(src, 0, 0);
    frame = offCtx.getImageData(0, 0, off.width, off.height);
    return true;
  }

  function px(x, y) {
    const i = ((y | 0) * frame.width + (x | 0)) * 4, d = frame.data;
    return [d[i], d[i + 1], d[i + 2]];
  }

  // Find the board. Once found, later frames only search small shifts around
  // the known spot (the board shakes/bounces), which badges and bright
  // backgrounds can't confuse. Falls back to a full search.
  // The cell size never changes unless the window is resized, so once known it
  // rejects false finds (badges such as the spiky B2B counter can cover the
  // board edge and make the loose fallback search lock onto the wrong shape).
  let baseGeo = null, trustedCell = null;
  const cellOk = g => !trustedCell || Math.abs(g.cell - trustedCell) / trustedCell < 0.03;
  function calibrate() {
    if (baseGeo) { const g = trackBoard(baseGeo); if (g) return g; }
    let g = findBoard();
    if (g && !cellOk(g)) g = null;
    if (g && !trustedCell) trustedCell = g.cell;   // only the strict search sets the size
    if (!g) { g = findBoardByBottom(); if (g && !cellOk(g)) g = null; }
    if (g) baseGeo = g;
    return g;
  }

  // Fallback full search from the bottom edge (a white line exactly 10 cells
  // wide that badges never cover), verified like trackBoard.
  function findBoardByBottom() {
    const { width, height } = frame;
    const cands = [];
    for (let y = 40; y < height - 2; y++) {
      let s = -1;
      for (let x = 0; x <= width; x++) {
        const on = x < width && isWhite(x, y) && !isWhite(x, y - 3);
        if (on && s < 0) s = x;
        if (!on && s >= 0) { const L = x - s; if (L >= 100 && L <= width * 0.6) cands.push({ x: s, y, L }); s = -1; }
      }
    }
    cands.sort((a, b) => b.L - a.L);
    for (const c of cands.slice(0, 12)) {
      const cell = c.L / 10, y0 = Math.round(c.y - 20 * cell);
      if (y0 < 0) continue;
      const g = trackBoard({ x0: c.x, y0, cell });
      if (g) return g;
    }
    return null;
  }

  function isWhite(x, y) {
    const i = ((y | 0) * frame.width + (x | 0)) * 4, d = frame.data;
    return d[i] > 200 && d[i + 1] > 200 && d[i + 2] > 200;
  }

  // Score shifts of the base geometry by how well the left edge (white line,
  // board to its right) and the bottom edge line up.
  function trackBoard(b) {
    const C = b.cell, hPx = Math.round(20 * C), wPx = Math.round(10 * C);
    let best = null, bestScore = -1;
    for (let dy = -12; dy <= 12; dy++) for (let dx = -8; dx <= 8; dx++) {
      const lx = b.x0 - 1 + dx, top = b.y0 + dy, by = top + hPx;
      if (lx < 4 || top < 0 || by >= frame.height || lx + wPx + 4 >= frame.width) continue;
      let s = 0;
      for (let y = top + 2; y < by - 2; y += 2) if (isWhite(lx, y) && !isWhite(lx + 3, y)) s++;
      for (let x = lx + 4; x < lx + wPx; x += 2) if (isWhite(x, by) && !isWhite(x, by - 3)) s++;
      if (s > bestScore) { bestScore = s; best = { x0: b.x0 + dx, y0: b.y0 + dy, cell: C }; }
    }
    const maxScore = (hPx - 4) / 2 + (wPx - 4) / 2;
    return bestScore >= maxScore * 0.6 ? best : null;
  }

  // Full search: the board's left edge and the outer right edge (after the
  // garbage meter) are thin white lines, 20 cells long, 10.8 cells apart.
  function findBoard() {
    // A frame edge is a thin white line with the (dark) board on one side.
    // Left edge: board to its right. Right outer edge: meter to its left.
    // Backgrounds can be bright (waterfalls, sky), so require the matching
    // pair: same length, same top, 10.8 cells apart.
    const { width, height, data } = frame;
    const white = (x, y) => { const i = (y * width + x) * 4; return data[i] > 200 && data[i + 1] > 200 && data[i + 2] > 200; };
    const GAP = 6;   // tolerate tiny breaks only, so background bits don't join the line
    const lefts = [], rights = [];
    for (let x = 4; x < width - 4; x++) {
      const L = { s: -1, last: -1e9, best: 0, top: 0 }, R = { s: -1, last: -1e9, best: 0, top: 0 };
      for (let y = 0; y < height; y++) {
        if (!white(x, y)) continue;
        for (const [st, side] of [[L, 3], [R, -3]]) {
          if (white(x + side, y)) continue;
          if (y - st.last > GAP) st.s = y;
          st.last = y;
          const len = y - st.s + 1;
          if (len > st.best) { st.best = len; st.top = st.s; }
        }
      }
      if (L.best > height * 0.15) lefts.push({ x, len: L.best, top: L.top });
      if (R.best > height * 0.15) rights.push({ x, len: R.best, top: R.top });
    }
    let best = null;
    for (const l of lefts) {
      const cell = l.len / H;
      for (const r of rights) {
        if (Math.abs(r.len - l.len) > 3 || Math.abs(r.top - l.top) > 3) continue;
        if (Math.abs((r.x - l.x) - 10.8 * cell) > 4) continue;
        if (!best || l.len > best.len) best = l;
      }
    }
    if (!best) return null;
    return { x0: best.x + 1, y0: best.top, cell: best.len / H };
  }

  function hueOf(r, g, b) {
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    if (!d) return 0;
    let h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h *= 60; return h < 0 ? h + 360 : h;
  }

  function hueToPiece(h) {
    let best = null, bd = 1e9;
    for (const [p, ph] of Object.entries(HUES)) {
      const d = Math.min(Math.abs(h - ph), 360 - Math.abs(h - ph));
      if (d < bd) { bd = d; best = p; }
    }
    return bd < 20 ? best : null;
  }

  // Identify the piece drawn around (cx, cy) in cell units relative to the board.
  // Returns a piece letter, null for empty, or undefined if unreadable.
  function pieceAt(cxCells, cyCells) {
    const { x0, y0, cell: C } = geo;
    const cx = x0 + cxCells * C, cy = y0 + cyCells * C;
    let n = 0, sr = 0, sg = 0, sb = 0;
    for (let y = cy - 1.2 * C; y < cy + 1.2 * C; y += 2)
      for (let x = cx - 2.2 * C; x < cx + 2.2 * C; x += 2) {
        const [r, g, b] = px(x, y), mx = Math.max(r, g, b), mn = Math.min(r, g, b);
        if (mx > 110 && mx - mn > 60) { n++; sr += r; sg += g; sb += b; }
      }
    if (n < 40) return null;
    return hueToPiece(hueOf(sr / n, sg / n, sb / n)) || undefined;
  }

  function readQueue() {
    const q = [];
    for (let k = 0; k < 5; k++) {
      const p = pieceAt(13.35, 2.31 + 3 * k);
      if (!p) return null;
      q.push(p);
    }
    return q;
  }

  function readHold() {
    const p = pieceAt(-2.65, 2.31);
    return p === undefined ? null : p;
  }

  // Hold box: a piece letter, 'empty', or 'locked' (greyed: hold already used
  // for the current piece, contents not readable).
  function readHoldState() {
    const p = pieceAt(-2.65, 2.31);
    if (p) return p;
    const { x0, y0, cell: C } = geo;
    const cx = x0 - 2.65 * C, cy = y0 + 2.31 * C;
    let grey = 0;
    for (let y = cy - 1.2 * C; y < cy + 1.2 * C; y += 2)
      for (let x = cx - 2.2 * C; x < cx + 2.2 * C; x += 2) {
        const [r, g, b] = px(x, y), mx = Math.max(r, g, b), mn = Math.min(r, g, b);
        if (mx > 38 && mx - mn < 20) grey++;
      }
    return grey >= 60 ? 'locked' : 'empty';
  }

  // Find the falling piece: exactly 4 same-coloured cells near the top that
  // form that piece's shape. Returns its letter or null.
  function detectActive() {
    const { x0, y0, cell: C } = geo;
    const R0 = -3, R1 = H - 1, lab = {};
    for (let r = R0; r <= R1; r++) for (let c = 0; c < W; c++) {
      const cx = x0 + (c + 0.5) * C, cy = y0 + (r + 0.5) * C;
      if (cy - 4 < 0) continue;
      const votes = {};
      for (const [dx, dy] of [[-3, -3], [3, -3], [0, 0], [-3, 3], [3, 3]]) {
        const [R, G, B] = px(cx + dx, cy + dy), mx = Math.max(R, G, B), mn = Math.min(R, G, B);
        if (mx > 110 && mx - mn > 60) { const p = hueToPiece(hueOf(R, G, B)); if (p) votes[p] = (votes[p] || 0) + 1; }
      }
      for (const [p, v] of Object.entries(votes)) if (v >= 4) lab[r + ',' + c] = p;
    }
    // connected components of same-letter cells
    const seen = new Set(), found = [];
    for (const key of Object.keys(lab)) {
      if (seen.has(key)) continue;
      const p = lab[key], comp = [], stack = [key];
      seen.add(key);
      while (stack.length) {
        const k = stack.pop(); comp.push(k.split(',').map(Number));
        const [r, c] = k.split(',').map(Number);
        for (const [dr, dc] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nk = (r + dr) + ',' + (c + dc);
          if (lab[nk] === p && !seen.has(nk)) { seen.add(nk); stack.push(nk); }
        }
      }
      if (comp.length === 4 && matchesShape(p, comp)) found.push({ p, cells: comp, top: Math.min(...comp.map(x => x[0])) });
    }
    if (!found.length) return null;
    // the falling piece has its grey ghost straight below it, or is still in
    // the spawn area; anything else is a piece of the stack that happens to
    // stand alone in its colour
    for (const f of found) { f.ghost = hasGhost(f.cells); f.floating = isFloating(f.cells); }
    const live = found.filter(f => f.ghost || f.top <= 1 || f.floating);
    if (!live.length) return null;
    live.sort((a, b) => (b.ghost - a.ghost) || (a.top - b.top));
    return live[0];
  }

  // A falling piece has nothing straight under any of its cells; a piece in
  // the stack rests on the floor or on other blocks.
  function cellFilled(r, c) {
    if (r >= H) return true;
    if (r < 0) return false;
    const { x0, y0, cell: C } = geo;
    const cx = x0 + (c + 0.5) * C, cy = y0 + (r + 0.5) * C;
    let n = 0;
    for (const [dx, dy] of [[-3, -3], [3, -3], [0, 0], [-3, 3], [3, 3]]) {
      const [R, G, B] = px(cx + dx, cy + dy), mx = Math.max(R, G, B), mn = Math.min(R, G, B);
      if (mx > 90 && mx - mn > 45) n++;
    }
    return n >= 3;
  }
  function isFloating(cells) {
    const own = new Set(cells.map(([r, c]) => r + ',' + c));
    return cells.every(([r, c]) => own.has((r + 1) + ',' + c) || !cellFilled(r + 1, c));
  }

  function cellGrey(r, c) {
    if (r < 0 || r >= H) return false;
    const { x0, y0, cell: C } = geo;
    const cx = x0 + (c + 0.5) * C, cy = y0 + (r + 0.5) * C;
    let n = 0;
    for (const [dx, dy] of [[-3, -3], [3, -3], [0, 0], [-3, 3], [3, 3]]) {
      const [R, G, B] = px(cx + dx, cy + dy), mx = Math.max(R, G, B), mn = Math.min(R, G, B);
      if (mx > 32 && mx < 130 && mx - mn < 25) n++;
    }
    return n >= 3;
  }

  function hasGhost(cells) {
    for (let dy = 1; dy < H; dy++) {
      if (cells.some(([r]) => r + dy >= H)) return false;
      if (cells.every(([r, c]) => cellGrey(r + dy, c))) return true;
    }
    return false;
  }

  function matchesShape(p, cells) {
    const norm = cs => { const mr = Math.min(...cs.map(x => x[0])), mc = Math.min(...cs.map(x => x[1])); return cs.map(([r, c]) => (r - mr) + ',' + (c - mc)).sort().join(' '); };
    const target = norm(cells);
    return SHAPES[p].some(rot => norm(rot.map(([x, y]) => [y, x])) === target);
  }

  function readBoard() {
    const { x0, y0, cell: C } = geo;
    const b = [];
    for (let r = 0; r < H; r++) {
      const row = new Array(W).fill(0);
      for (let c = 0; c < W; c++) {
        const cx = x0 + (c + 0.5) * C, cy = y0 + (r + 0.5) * C;
        let filled = 0;
        for (const [dx, dy] of [[-3, -3], [3, -3], [0, 0], [-3, 3], [3, 3]]) {
          const [R, G, B] = px(cx + dx, cy + dy), mx = Math.max(R, G, B), mn = Math.min(R, G, B);
          if (mx > 90 && mx - mn > 45) filled++;
        }
        row[c] = filled >= 3 ? 1 : 0;
      }
      b.push(row);
    }
    // the falling piece can poke into the top rows; the bot never stacks that high
    b[0].fill(0); b[1].fill(0);
    return b;
  }

  // ---------------------------------------------------------------------------
  // Search
  // ---------------------------------------------------------------------------
  // Boards are arrays of H row bitmasks (bit x = column x, row 0 = top) inside
  // the search; the outside world uses arrays of 0/1 rows.
  const FULL = (1 << W) - 1;
  const toBits = b => b.map(r => r.reduce((m, v, x) => v ? m | (1 << x) : m, 0));
  const fromBits = b => b.map(m => { const r = new Array(W); for (let x = 0; x < W; x++) r[x] = (m >> x) & 1; return r; });
  const COLS = Array.from({ length: W }, (_, well) => [...Array(W).keys()].filter(x => x !== well));

  // Per piece/rotation: row masks (relative to bx = 0) and the legal bx range.
  const PIECE = {};
  for (const [p, rots] of Object.entries(SHAPES)) {
    PIECE[p] = rots.map(cells => {
      const xs = cells.map(c => c[0]), ys = cells.map(c => c[1]);
      const rows = [];
      for (let dy = Math.min(...ys); dy <= Math.max(...ys); dy++) {
        let m = 0; for (const [cx, cy] of cells) if (cy === dy) m |= 1 << cx;
        rows.push([dy, m]);
      }
      return { cells, rows, bxMin: -Math.min(...xs), bxMax: W - 1 - Math.max(...xs) };
    });
  }

  const shift = (m, bx) => bx >= 0 ? m << bx : m >> -bx;
  function fitsS(b, rows, bx, by) {
    for (let i = 0; i < rows.length; i++) {
      const y = by + rows[i][0];
      if (y >= H) return false;
      if (y >= 0 && (b[y] & shift(rows[i][1], bx))) return false;
    }
    return true;
  }

  // Hard-drop placements of `piece` (spawn rotation then shift then drop).
  function placementsB(b, piece) {
    const out = [], seen = new Set();
    PIECE[piece].forEach((P, rot) => {
      // only columns the piece can slide to from spawn without bumping the stack
      if (!fitsS(b, P.rows, SPAWN_X, SPAWN_Y)) return;
      let lo = SPAWN_X, hi = SPAWN_X;
      while (lo - 1 >= P.bxMin && fitsS(b, P.rows, lo - 1, SPAWN_Y)) lo--;
      while (hi + 1 <= P.bxMax && fitsS(b, P.rows, hi + 1, SPAWN_Y)) hi++;
      for (let bx = lo; bx <= hi; bx++) {
        let by = SPAWN_Y;
        while (fitsS(b, P.rows, bx, by + 1)) by++;
        // same cells reached by another rotation (O, S/Z/I mirrors): skip
        const key = P.rows.map(([dy, m]) => (by + dy) * 4096 + shift(m, bx)).join(',');
        if (seen.has(key)) continue;
        seen.add(key);
        const nb = b.slice();
        let ok = true;
        for (const [dy, m] of P.rows) { const y = by + dy; if (y < 0) { ok = false; break; } nb[y] |= shift(m, bx); }
        if (!ok) continue;
        let lines = 0;
        for (let y = H - 1, w = H - 1; y >= 0; y--) {
          if (nb[y] === FULL) { lines++; continue; }
          nb[w--] = nb[y];
          if (y === 0) while (w >= 0) nb[w--] = 0;
        }
        if (lines) for (let y = 0; y < lines; y++) nb[y] = 0;
        out.push({ rot, bx, board: nb, lines });
      }
    });
    return out;
  }

  // Board features shared by evaluation and line valuation.
  function feats(b) {
    const h = new Array(W).fill(0);
    let holes = 0, covered = 0, holeRows = 0, seen = 0;
    const above = new Array(W).fill(0);
    for (let y = 0; y < H; y++) {
      const r = b[y];
      const hole = seen & ~r & FULL;
      if (hole) {
        holeRows++;
        for (let x = 0; x < W; x++) if ((hole >> x) & 1) { holes++; covered += above[x]; }
      }
      for (let x = 0; x < W; x++) if ((r >> x) & 1) { above[x]++; if (!h[x]) h[x] = H - y; }
      seen |= r;
    }
    return { h, holes, covered, holeRows };
  }

  function evaluateB(b) {
    const w = CFG.w, well = CFG.well, f = feats(b), h = f.h;
    let s = w.hole * f.holes + w.covered * f.covered + w.holeRow * f.holeRows;
    // blocks in the well column above its floor
    s += w.wellBlock * h[well];
    // rows full except the well, counted up from the well's floor
    let ready = 0;
    for (let y = H - 1 - h[well]; y >= 0; y--) {
      if ((b[y] | (1 << well)) !== FULL || (b[y] >> well) & 1) break;
      ready++;
    }
    s += w.ready * Math.min(ready, 4);
    let agg = 0, maxh = 0;
    const cols = COLS[well];
    for (let i = 0; i < cols.length; i++) {
      const hx = h[cols[i]];
      agg += hx; if (hx > maxh) maxh = hx;
      if (i > 0) { const d = Math.abs(hx - h[cols[i - 1]]); s += w.bump * d + w.bump2 * d * d; }
      // a 1-wide gap outside the well that only an I can fill; deeper = worse
      const l = i > 0 ? h[cols[i - 1]] : 99, r = i < cols.length - 1 ? h[cols[i + 1]] : 99;
      const d = Math.min(l, r) - hx;
      if (d >= 3) s += w.deepWell * (d - 2) + w.deepWell2 * (d - 2) * (d - 2);
    }
    s += w.height * agg;
    if (maxh > w.tallFrom) s += w.tall * (maxh - w.tallFrom) * (maxh - w.tallFrom);
    return s;
  }

  // Value of clearing `lines` going from board a to board b.
  // Tetrises only, except digging out holes or when about to top out.
  function lineValueB(lines, a, b) {
    if (!lines) return 0;
    if (lines === 4) return CFG.w.tetris;
    const fa = feats(a), maxh = Math.max(...fa.h);
    if (maxh >= CFG.w.burnOkFrom) return CFG.w.burnOk * lines;
    if (fa.holeRows >= CFG.w.digFrom) { const fb = feats(b); if (fb.holes < fa.holes) return CFG.w.dig * lines; }
    return CFG.w.burn;
  }

  // Options for one turn: place the current piece, or swap via hold.
  function turnOptions(cur, hold, queue, qi, canHold) {
    const opts = [{ piece: cur, hold, useHold: false, qUsed: 0 }];
    if (!canHold) return opts;
    if (hold) { if (hold !== cur) opts.push({ piece: hold, hold: cur, useHold: true, qUsed: 0 }); }
    else if (queue[qi]) opts.push({ piece: queue[qi], hold: cur, useHold: true, qUsed: 1 });
    return opts;
  }

  // Beam search over the current piece + the visible queue (with hold).
  function bestMoveB(b, cur, hold, queue, canHold = true) {
    const w = CFG.w;
    let beam = [{ b, cur, hold, qi: 0, acc: 0, first: null }];
    let last = null;
    const depth = Math.min(CFG.depth, 1 + queue.length);
    for (let d = 0; d < depth; d++) {
      const kids = new Map();
      for (const n of beam) {
        if (!n.cur) continue;
        for (const o of turnOptions(n.cur, n.hold, queue, n.qi, canHold)) {
          for (const a of placementsB(n.b, o.piece)) {
            const acc = n.acc + lineValueB(a.lines, n.b, a.board);
            const qi = n.qi + o.qUsed;
            const score = acc + evaluateB(a.board) + (o.hold === 'I' ? w.holdI : 0);
            const key = a.board.join(',') + o.hold + qi;
            const old = kids.get(key);
            if (old && old.score >= score) continue;
            kids.set(key, {
              b: a.board, cur: queue[qi], hold: o.hold, qi: qi + 1, acc, score,
              first: n.first || { rot: a.rot, bx: a.bx, board: a.board, lines: a.lines, piece: o.piece, useHold: o.useHold, qUsed: o.qUsed, holdAfter: o.hold },
            });
          }
        }
      }
      if (!kids.size) break;
      beam = [...kids.values()].sort((x, y) => y.score - x.score).slice(0, CFG.beam);
      last = beam;
    }
    if (!last) return null;
    return { ...last[0].first, score: last[0].score };
  }

  // Array-board wrappers (screen reader / simulator use 0/1 rows).
  function bestMove(board, cur, hold, queue, canHold = true) {
    const m = bestMoveB(toBits(board), cur, hold, queue, canHold);
    return m && { ...m, board: fromBits(m.board) };
  }
  function evaluate(board) { return evaluateB(toBits(board)); }

  // ---------------------------------------------------------------------------
  // Input
  // ---------------------------------------------------------------------------
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  function fire(type, k) {
    const ev = new KeyboardEvent(type, { key: k.key, code: k.code, keyCode: k.keyCode, which: k.keyCode, bubbles: true, cancelable: true });
    (document.activeElement || document.body).dispatchEvent(ev);
  }

  async function tap(name) {
    const k = CFG.keys[name];
    fire('keydown', k); await sleep(CFG.keyHoldMs);
    fire('keyup', k); await sleep(CFG.keyGapMs);
  }

  // `from` = the piece's current pose if it isn't at spawn (after a resync)
  async function perform(move, from) {
    if (move.useHold) await tap('hold');
    const r0 = from ? from.rot : 0, x0 = from ? from.bx : SPAWN_X;
    const dr = (move.rot - r0 + 4) % 4;
    if (dr === 1) await tap('cw');
    else if (dr === 2) { await tap('cw'); await tap('cw'); }
    else if (dr === 3) await tap('ccw');
    const dx = move.bx - x0;
    for (let i = 0; i < Math.abs(dx); i++) await tap(dx < 0 ? 'left' : 'right');
    await tap('drop');
  }

  // ---------------------------------------------------------------------------
  // Main loop
  // ---------------------------------------------------------------------------
  const state = { on: false, running: false, placed: 0, lines: 0, tetrises: 0, burns: 0, resyncs: 0, syncFails: 0, mismatches: 0, strikes: 0, blind: 0,
    everWorked: false, cur: null, curPos: null, q: null, expected: null, lastMove: null, log: [], trace: [], msg: 'off' };

  function trace(ev, extra) {
    state.trace.push(Object.assign({ t: Math.round(performance.now()), n: state.placed, ev }, extra));
    if (state.trace.length > 200) state.trace.shift();
  }

  // has `nq` advanced by exactly `k` relative to `q`?
  // (one misread queue slot is tolerated; the slot right after must match)
  const shiftedBy = (q, nq, k) => {
    if (!q || !nq || nq[0] !== q[k]) return false;
    let bad = 0;
    for (let i = k; i < q.length; i++) if (nq[i - k] !== q[i]) bad++;
    return bad <= 1;
  };

  // Wait for the queue to advance by k. Time while the queue is hidden (level-up
  // flash etc.) doesn't count against the normal timeout.
  async function waitShift(q, k, timeoutMs = CFG.shiftTimeoutMs) {
    let visibleMs = 0, hiddenMs = 0, last = performance.now();
    for (;;) {
      let nq = null;
      if (grabFrame() && geo) nq = readQueue();
      if (shiftedBy(q, nq, k)) return nq;
      const now = performance.now(), dt = now - last; last = now;
      if (nq) visibleMs += dt; else hiddenMs += dt;
      if (visibleMs > timeoutMs || hiddenMs > 8000) return null;
      await sleep(8);
    }
  }

  function holdFromState(hs) { return hs === 'locked' ? undefined : hs === 'empty' ? null : hs; }

  // Rotation and box column of a piece from its screen cells ([row, col]).
  function poseOf(p, cells) {
    const key = cs => cs.map(([r, c]) => r * 100 + c).sort((a, b) => a - b).join(',');
    const target = key(cells);
    const r0 = Math.min(...cells.map(c => c[0])), c0 = Math.min(...cells.map(c => c[1]));
    for (let rot = 0; rot < SHAPES[p].length; rot++) {
      const sh = SHAPES[p][rot];
      const mx = Math.min(...sh.map(s => s[0])), my = Math.min(...sh.map(s => s[1]));
      const bx = c0 - mx, by = r0 - my;
      if (key(sh.map(([x, y]) => [by + y, bx + x])) === target) return { rot, bx };
    }
    return null;
  }

  // Work out which piece is falling by looking at the screen. Never presses a
  // key blindly: a blind hold/drop is what used to wreck the stack.
  async function sync() {
    const t0 = performance.now();
    while (performance.now() - t0 < 2000) {
      if (grabFrame()) {
        const g = calibrate();
        if (g) {
          geo = g;
          const q = readQueue(), act = q && detectActive();
          if (act) {
            const hs = readHoldState();
            state.cur = act.p; state.q = q; state.hold = holdFromState(hs); state.activeCells = act.cells;
            state.curPos = poseOf(act.p, act.cells);
            state.expected = null;
            trace('sync', { p: act.p, pos: state.curPos, hold: hs });
            return true;
          }
        }
      }
      await sleep(15);
    }
    trace('syncfail');
    return false;
  }

  // Board read 3 times over ~100ms and identical every time (effects such as
  // line-clear fades paint short-lived phantom blocks).
  async function confirmedRead(first) {
    for (let i = 0; i < 2; i++) {
      await sleep(50);
      if (!grabFrame()) return null;
      const b = readNow();
      if (!b || countDiff(b, first)) return null;
    }
    return first;
  }

  async function loop() {
    if (state.running) return;
    state.running = true;
    try {
      while (state.on && window.__tbotId === myId) {
        if (!grabFrame()) { status('no canvas'); await sleep(300); continue; }
        if (!geo) { geo = calibrate(); if (!geo) { status('no board found'); await sleep(500); continue; } }
        if (!state.cur) {
          if (!readQueue()) { status('no queue (not in game?)'); geo = null; await sleep(300); continue; }
          if (!(await sync())) { status('waiting for a piece'); await sleep(100); }
          continue;
        }

        // Never stall here: gravity keeps running. Read the frame in which the new
        // piece just spawned (it's still above the board), then play from the model.
        let board;
        const seen = readNow();
        if (!state.expected) {
          // first read after a sync: the falling piece may already be inside the board
          board = null;
          for (let i = 0; i < 8 && !board; i++) {
            if (i) { await sleep(25); grabFrame(); }
            const g = calibrate(); if (!g) continue;
            geo = g;
            const b = readBoard();
            for (const [r, c] of state.activeCells || []) if (r >= 0 && r < H) b[r][c] = 0;
            if (plausible(b)) board = b;
          }
          state.activeCells = null;
          if (!board) { status('screen busy'); state.cur = null; continue; }
        } else {
          board = state.expected;
          if (!seen) {
            // playing blind lets the model drift from the real stack (that is how
            // the centre towers happened): after 2 blind turns, insist on a read
            if (++state.blind >= 2) {
              const b = await readStableBoard(8);
              const b2 = b && await confirmedRead(b);
              if (b2) {
                state.blind = 0;
                if (countDiff(b2, board)) { state.mismatches++; trace('adoptBlind', { diff: countDiff(b2, board) }); board = b2; }
              } else trace('blind', { k: state.blind, why: state.readFail });
            }
          } else state.blind = 0;
          if (seen && countDiff(seen, board)) {
            // a real disagreement (misdrop, eaten key) is stable; a phantom is not
            const diff = countDiff(seen, board);
            const sure = await confirmedRead(seen);
            if (sure) {
              state.mismatches++; state.strikes = 0;
              const f = b => b.map(r => r.map(v => v ? '#' : '.').join(''));
              state.log.push({ n: state.placed, diff, last: state.lastMove, read: f(seen), exp: f(board) });
              if (state.log.length > 20) state.log.shift();
              trace('adopt', { diff });
              board = seen;
            }
          } else if (seen) state.strikes = 0;
        }
        if (frame && geo) {
          const act = detectActive();
          if (act && act.top <= 1 && act.p !== state.cur) { trace('curfix', { was: state.cur, now: act.p }); state.cur = act.p; }
        }
        if (state.hold === undefined) { const h = holdFromState(readHoldState()); if (h !== undefined) state.hold = h; }  // learn hold after sync
        const holdKnown = state.hold !== undefined;
        const q = state.q;
        const move = bestMove(board, state.cur, holdKnown ? state.hold : null, q, holdKnown);
        if (!move) { status('no move'); state.cur = null; await sleep(300); continue; }

        // after a resync the piece may not be at its spawn pose; holding resets it
        await perform(move, move.useHold ? null : state.curPos);
        state.curPos = null;
        state.placed++; state.lines += move.lines; if (move.lines === 4) state.tetrises++; else if (move.lines) state.burns++;
        state.expected = move.board;
        if (move.useHold) state.hold = move.holdAfter;
        state.lastMove = { piece: move.piece, rot: move.rot, bx: move.bx, hold: move.useHold, lines: move.lines };

        // queue advances by 1 per placed piece, +1 if hold pulled from the queue
        const k = 1 + move.qUsed;
        const nq = await waitShift(q, k);
        if (!nq) {
          state.resyncs++; state.cur = null;
          trace('noshift', { q: q.join(''), k, read: readQueue() && readQueue().join('') });
          if (!state.everWorked && ++state.syncFails >= 3) {
            // never once got a reaction: almost always custom controls
            state.on = false;
            status('the game is not reacting to the bot\'s keys. Press F9 to set your TETR.IO controls');
            break;
          }
          status('lost sync, resyncing');
          continue;
        }
        state.syncFails = 0; state.everWorked = true;
        state.cur = q[k - 1];
        state.q = nq;
        status(`${state.placed} pcs · ${state.tetrises} quads · ${state.burns} non-quad clears · ${state.resyncs} resyncs`);
      }
    } catch (e) {
      console.error('[bot]', e); status('error: ' + e.message); state.on = false;
    } finally {
      state.running = false;
      if (!state.on && state.syncFails < 3) status('off');
    }
  }

  // Board from the current frame, or null if the frame is unusable
  // (no board found, flash/level-up screen, or a mid-bounce offset read).
  function readNow() {
    if (!frame) return null;
    const g = calibrate();   // the board shakes/bounces after drops and clears
    if (!g) return null;
    geo = g;
    if (!readQueue()) { state.readFail = 'queue'; return null; }
    const b = readBoard();
    // the falling piece may already be inside the visible board at high gravity
    const act = detectActive();
    if (act) for (const [r, c] of act.cells) if (r >= 0 && r < H) b[r][c] = 0;
    if (!plausible(b)) { state.readFail = 'implausible'; return null; }
    return b;
  }

  // Board read from a frame where the queue is readable (skips flashes / level-up screens).
  async function readStableBoard(tries = 40) {
    for (let i = 0; i < tries; i++) {
      if (grabFrame()) {
        const g = calibrate();   // the board shakes/bounces after drops and clears
        if (g) {
          geo = g;
          if (readQueue()) {
            const b = readBoard();
            if (plausible(b)) return b;
          }
        }
      }
      await sleep(25);
    }
    return null;
  }

  // Line clears only ever leave empty rows at the top, so an empty row under a
  // non-empty one means we read a moving/offset board.
  // A completely full row only exists during the line-clear animation.
  function plausible(b) {
    let seen = false;
    for (let r = 0; r < H; r++) {
      if (b[r].every(v => v)) return false;
      const any = b[r].some(v => v);
      if (any) seen = true; else if (seen) return false;
    }
    return true;
  }

  function countDiff(a, b) {
    let d = 0;
    for (let r = 2; r < H; r++) for (let c = 0; c < W; c++) if (a[r][c] !== b[r][c]) d++;
    return d;
  }

  // ---------------------------------------------------------------------------
  // UI
  // ---------------------------------------------------------------------------
  let badge = null;
  function status(msg) {
    state.msg = msg;
    if (!badge && document.body) {
      badge = document.createElement('div');
      badge.style.cssText = 'position:fixed;left:8px;bottom:8px;z-index:2147483647;padding:4px 8px;font:12px monospace;color:#fff;background:rgba(0,0,0,.75);border:1px solid #555;border-radius:4px;cursor:pointer;user-select:none';
      badge.title = "Click or press " + CFG.toggleKey + " to toggle, F9 to set your keys";
      badge.addEventListener('click', toggle);
      document.body.appendChild(badge);
    }
    if (badge) { badge.textContent = `BOT ${state.on ? "ON" : "OFF"} · ${msg} · [${CFG.toggleKey} on/off · F9 keys]`; badge.style.borderColor = state.on ? '#3c6' : '#555'; }
  }

  function toggle() {
    if (setup) return;
    state.on = !state.on;
    state.cur = null; state.expected = null; state.syncFails = 0;
    status(state.on ? 'starting' : 'off');
    if (state.on) loop();
  }

  // ---------------------------------------------------------------------------
  // Key setup (F9): press your own TETR.IO key for each action. Saved in this
  // browser so it survives reloads.
  // ---------------------------------------------------------------------------
  const KEY_STORE = 'tbot.keys.v1';
  const SETUP_STEPS = [['left', 'MOVE LEFT'], ['right', 'MOVE RIGHT'], ['cw', 'ROTATE CLOCKWISE'],
    ['ccw', 'ROTATE COUNTER-CLOCKWISE'], ['hold', 'HOLD'], ['drop', 'HARD DROP']];
  try {
    const saved = JSON.parse(localStorage.getItem(KEY_STORE) || 'null');
    if (saved) for (const [name] of SETUP_STEPS) if (saved[name] && saved[name].code) CFG.keys[name] = saved[name];
  } catch (e) { /* storage blocked: use defaults */ }

  let setup = null;   // { step, keys }
  function startSetup() {
    state.on = false;
    setup = { step: 0, keys: {} };
    status(`key setup: press your ${SETUP_STEPS[0][1]} key (Esc cancels)`);
  }
  function setupKey(e) {
    if (e.key === 'Escape') { setup = null; status('key setup cancelled'); return; }
    const [name] = SETUP_STEPS[setup.step];
    setup.keys[name] = { key: e.key, code: e.code, keyCode: e.keyCode };
    setup.step++;
    if (setup.step < SETUP_STEPS.length) { status(`key setup: press your ${SETUP_STEPS[setup.step][1]} key (Esc cancels)`); return; }
    Object.assign(CFG.keys, setup.keys);
    try { localStorage.setItem(KEY_STORE, JSON.stringify(setup.keys)); } catch (err) { /* not saved */ }
    setup = null;
    state.syncFails = 0;
    status('keys saved. Press ' + CFG.toggleKey + ' to start');
  }

  // Only the newest loaded copy of the script reacts (never two bots at once).
  if (window.__tbot) window.__tbot.state.on = false;
  window.__tbotId = (window.__tbotId || 0) + 1;
  const myId = window.__tbotId;
  window.addEventListener('keydown', e => {
    if (window.__tbotId !== myId || !e.isTrusted) return;
    if (setup) {   // swallow keys during setup so the game doesn't act on them
      e.preventDefault(); e.stopImmediatePropagation();
      if (!e.repeat) setupKey(e);
      return;
    }
    if (e.key === CFG.toggleKey) { e.preventDefault(); e.stopPropagation(); toggle(); }
    else if (e.key === 'F9') { e.preventDefault(); e.stopPropagation(); startSetup(); }
  }, true);
  window.addEventListener('keyup', e => {
    if (setup && e.isTrusted && window.__tbotId === myId) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);
  document.addEventListener('DOMContentLoaded', () => status('off'));

  // debug handle
  window.__tbot = { CFG, SHAPES, state, toggle, grabFrame, calibrate, readQueue, readHold, readHoldState, detectActive, readBoard, bestMove, evaluate,
    get geo() { return geo; }, set geo(g) { geo = g; } };
  console.log('[bot] loaded — press ' + CFG.toggleKey + ' in game');
})();
