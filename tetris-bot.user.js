// ==UserScript==
// @name         TETR.IO Bot
// @namespace    tetris-bot
// @version      1.9.24
// @description  Reads the TETR.IO board and plays using simulated key presses. The Humanness slider adjusts move timing and strategy, and a separate speed cap limits pieces per second.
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
  const soloEngine = typeof document !== 'undefined' && document.currentScript?.hasAttribute('data-solo-engine');
  if (!soloEngine && typeof HTMLCanvasElement !== 'undefined') {
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, attrs) {
      if (type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl') {
        attrs = Object.assign({}, attrs, { preserveDrawingBuffer: true });
      }
      return origGetContext.call(this, type, attrs);
    };
  }

  // ---------------------------------------------------------------------------
  // Config
  // ---------------------------------------------------------------------------
  const CFG = {
    toggleKey: 'F8',
    rates: { hardDrop: null, tSpin: null, mistake: null }, // null follows the original planner
    maxPps: 2,          // initial pieces per second cap; saved settings override it
    botPercent: 0,      // Saved planner strength, inverse of the Humanness slider
    keyHoldMs: 0,       // how long each key is held down (0 = one event-loop turn; TETR.IO still sees every tap)
    keyGapMs: 0,        // gap between key presses
    shiftTimeoutMs: 1500,
    // TETR.IO default controls
    keys: {
      left:  { key: 'ArrowLeft',  code: 'ArrowLeft',  keyCode: 37 },
      right: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
      cw:    { key: 'ArrowUp',    code: 'ArrowUp',    keyCode: 38 },
      ccw:   { key: 'z',          code: 'KeyZ',       keyCode: 90 },
      hold:  { key: 'c',          code: 'KeyC',       keyCode: 67 },
      drop:  { key: ' ',          code: 'Space',      keyCode: 32 },
      soft:  { key: 'ArrowDown',  code: 'ArrowDown',  keyCode: 40 },
      flip:  { key: 'a',          code: 'KeyA',       keyCode: 65 },   // rotate 180
    },
    use180: true,       // set false if you have no 180 key
    softWaitMs: 1500,   // max time to hold soft drop waiting for the piece to land
    tucks: true,        // soft drop moves (tucks/spins); turned off by itself if soft drop is slow
    slowSoftMs: 120,    // a soft drop slower than this means SDF isn't maxed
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
      perfectClear: 1600, // bonus for sending a perfect clear in versus
      tspin: [0, 100, 600, 900],   // full T-spin single/double/triple
      burn: -3000,        // avoid low-value clears unless digging or under pressure
      dig: -50,           // ...unless it removes holes (per line) once there are
      digFrom: 1,         //    this many rows with holes...
      burnOk: 15,         // ...or the stack is about to top out
      burnOkFrom: 9,
      // Human styles: single, double, triple, Tetris. Singles only when
      // digging or stacked high; doubles are routine, Tetrises when an I comes.
      mixed: [0, -250, 140, 280, 560],
      holdI: 25,
      // Perfect play only (0%/10%). Won 31-1 (1v1) and 30-2 (battle royale)
      // against the fixed-well bot in bench.js; see README → Benchmarks.
      tslot: [0, 300, 700],     // best T-spin double slot on the board, by rows a T there would complete (0, 1, 2); 0 for an empty slot, or the bot farms overhang towers
      flexWell: true,     // the well is the lowest column instead of always CFG.well
      wellCol: [20, 0, 0, 0, 0, 0, 0, 0, 0, 20],   // with flexWell: preference per well column
      flexReady: 15,      // with flexWell: per Tetris-ready row (replaces `ready`)
      // Perfect play scores clears by the attack they send (attackFor), not
      // by "Tetris or burn": T-spins, Surge and cancelling garbage all count.
      attackModel: true,
      atk: 100,           // per line of attack sent (or cancelled)
      plain: -150,        // a clear that breaks back-to-back (single/double/triple)
      spinBonus: 200,     // extra for a full T-spin clear (uses a T well; keeps the stack shape)
      b2bAlive: 300,      // the streak is still alive at the end of the plan
      b2bLevel: 30,       // ...per level of it (up to 8): Surge grows from level 4
      pending: -60,       // per row of incoming garbage the plan doesn't cancel
      dangerFrom: 9,      // stack height + incoming rows where survival comes first:
      dangerLine: 60,     //   each cleared line is worth this, plain clears cost nothing,
      danger: -60,        //   times (height + incoming - dangerFrom)^2 at the end of the plan,
      dangerB2b: 0.5,     //   and the streak counts this much
      pressureHeight: 1,  // rows of incoming garbage counted toward stack height
      overhang: -50,      // one-off cost per cell a placement covers (even if a later tuck fills it)          // keeping an I in hold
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

  // Once the board is known only the area around it is read back (board, hold,
  // queue, spawn rows and room for shake): a fraction of the full canvas.
  // `frame` keeps its offset (ox, oy) inside the canvas; coordinates stay global.
  function grabFrame(full) {
    const src = document.getElementById('pixi');
    if (!src || !src.width) return false;
    if (!off) { off = document.createElement('canvas'); offCtx = off.getContext('2d', { willReadFrequently: true }); }
    if (off.width !== src.width || off.height !== src.height) { off.width = src.width; off.height = src.height; geo = null; baseGeo = null; trustedCell = null; }
    let x = 0, y = 0, w = off.width, h = off.height;
    if (baseGeo && !full) {
      const C = baseGeo.cell;
      x = Math.max(0, Math.floor(baseGeo.x0 - (baseGeo.wideMeter ? 7 : 5) * C - 24)); y = Math.max(0, Math.floor(baseGeo.y0 - 3.5 * C - 24));
      w = Math.min(off.width, Math.ceil(baseGeo.x0 + 16 * C + 24)) - x; h = Math.min(off.height, Math.ceil(baseGeo.y0 + 20 * C + 24)) - y;
    }
    offCtx.clearRect(x, y, w, h);
    offCtx.drawImage(src, x, y, w, h, x, y, w, h);
    frame = offCtx.getImageData(x, y, w, h);
    frame.ox = x; frame.oy = y; frame.full = !(baseGeo && !full);
    return true;
  }

  function px(x, y) {
    const i = (((y | 0) - frame.oy) * frame.width + ((x | 0) - frame.ox)) * 4, d = frame.data;
    return [d[i], d[i + 1], d[i + 2]];
  }

  // Find the board. Once found, later frames only search small shifts around
  // the known spot (the board shakes/bounces), which badges and bright
  // backgrounds can't confuse. Falls back to a full search.
  // The cell size never changes unless the window is resized, so once known it
  // rejects false finds (badges such as the spiky B2B counter can cover the
  // board edge and make the loose fallback search lock onto the wrong shape).
  let baseGeo = null, trustedCell = null;
  function resetTracking() {
    geo = baseGeo = trustedCell = null;
    lastShift = [0, 0];
    state.noQueue = 0;
  }
  const cellOk = g => !trustedCell || Math.abs(g.cell - trustedCell) / trustedCell < 0.03;
  // On split boards the player is on the left. Solo
  // and Quick Play center it. Allow a cell of shake around the midpoint.
  // This check runs on full frames, before an opponent can become baseGeo.
  const onPlayerSide = (left, cell) => left + W * cell / 2 <= frame.width / 2 + cell;
  function hasQueueAt(g) {
    const previous = geo;
    geo = g;
    const queue = readQueue();
    geo = previous;
    return !!queue;
  }
  function calibrate() {
    if (baseGeo) { const g = trackBoard(baseGeo); if (g) return g; }
    if (!frame.full) grabFrame(true);   // lost it: search the whole canvas
    let g = findBoard();
    if (g && (!cellOk(g) || !hasQueueAt(g))) g = null;
    if (g && !trustedCell) trustedCell = g.cell;   // only the strict search sets the size
    if (!g) g = findBoardByBottom();
    if (!g) g = findBoardByBottom(true);
    if (g) baseGeo = g;
    return g;
  }

  // A beveled floor is visible even when the side walls are interrupted.
  // Search the standard frame first so colored scenery cannot displace it.
  function findBoardByBottom(amber = false) {
    const rim = amber ? isAmber : isWhite;
    const { width, height } = frame;
    const cands = [];
    for (let y = 40; y < height - 2; y++) {
      let s = -1;
      for (let x = 0; x <= width; x++) {
        const on = x < width && rim(x, y) && !rim(x, y - 3);
        if (on && s < 0) s = x;
        if (!on && s >= 0) {
          const L = x - s;
          if (L >= 100 && L <= width * 0.6 && (amber || onPlayerSide(s, L / W))) cands.push({ x: s, y, L });
          s = -1;
        }
      }
    }
    cands.sort((a, b) => b.L - a.L);
    for (const c of cands.slice(0, 12)) {
      let x0 = c.x, boardWidth = c.L;
      // On beveled frames the horizontal floor stops short of both side
      // walls. Measure between their inner faces one cell above the floor.
      const sideY = c.y - Math.round(c.L / W);
      const limit = Math.ceil(c.L / W / 2);
      let left = c.x, right = c.x + c.L - 1;
      while (left > Math.max(0, c.x - limit) && !rim(left, sideY)) left--;
      while (right < Math.min(width - 1, c.x + c.L + limit) && !rim(right, sideY)) right++;
      if (rim(left, sideY) && rim(right, sideY) &&
          !rim(left + 1, sideY) && !rim(right - 1, sideY)) {
        x0 = left + 1;
        boardWidth = right - x0;
      }
      const cell = boardWidth / W, y0 = Math.round(c.y - H * cell);
      if (y0 < 0) continue;
      let wideMeter = false;
      if (amber) {
        // Reject the small background boards. A large off-center playfield
        // must also have the inset meter and a matching right wall.
        if (H * cell < height * 0.45) continue;
        let sides = 0, meter = 0;
        for (let row = 0; row < H; row++) {
          const y = y0 + (row + 0.5) * cell;
          if (rim(x0 - 1, y) && rim(x0 + boardWidth, y)) sides++;
          if (rim(x0 - 1.1 * cell, y)) meter++;
        }
        wideMeter = meter >= 12;
        if (sides < 12 || (!onPlayerSide(x0, cell) && (!wideMeter || boardWidth < width * 0.23))) continue;
      } else if (!onPlayerSide(x0, cell)) continue;
      const g = trackBoard(amber ? { x0, y0, cell, amber, wideMeter } : { x0, y0, cell });
      if (!g || !cellOk(g)) continue;
      if (hasQueueAt(g)) return g;
    }
    return null;
  }

  function isWhite(x, y) {
    const i = (((y | 0) - frame.oy) * frame.width + ((x | 0) - frame.ox)) * 4, d = frame.data;
    return d[i] > 200 && d[i + 1] > 200 && d[i + 2] > 200;
  }

  // The orange frame fades toward the floor and can turn red. Keep this separate from
  // tile colors and the white-frame search.
  function isAmber(x, y) {
    const i = (((y | 0) - frame.oy) * frame.width + ((x | 0) - frame.ox)) * 4, d = frame.data;
    const r = d[i], g = d[i + 1], b = d[i + 2];
    return r >= 150 && r > g + 32 && ((g >= 75 && g > b + 16) || (g < 90 && b < 60));
  }

  // Score shifts of the base geometry by how well the left edge (frame line,
  // board to its right) and the bottom edge line up.
  // Shifts are tried nearest-first from where the board was last seen; a
  // near-perfect match ends the search early (the board is usually still).
  let lastShift = [0, 0];
  const SHIFTS = [];
  for (let dy = -12; dy <= 12; dy++) for (let dx = -8; dx <= 8; dx++) SHIFTS.push([dx, dy]);
  function trackBoard(b) {
    const rim = b.amber ? isAmber : isWhite;
    const C = b.cell, hPx = Math.round(20 * C), wPx = Math.round(10 * C);
    const maxScore = (hPx - 4) / 2 + (wPx - 4) / 2;
    const x1 = frame.ox + frame.width, y1 = frame.oy + frame.height;
    let best = null, bestScore = -1;
    const [sx, sy] = lastShift;
    const order = [[sx, sy], ...SHIFTS];
    for (const [dx, dy] of order) {
      const lx = b.x0 - 1 + dx, top = b.y0 + dy, by = top + hPx;
      if (lx < frame.ox + 4 || top < frame.oy || by >= y1 || lx + wPx + 4 >= x1) continue;
      let s = 0;
      for (let x = lx + 4; x < lx + wPx; x += 2) if (rim(x, by) && !rim(x, by - 3)) s++;
      // On entry the entire board slides upward. Its tall side alone can
      // match a stale position even when the sampled floor is the nameplate.
      if (s < (wPx - 4) / 2 * 0.35) continue;
      for (let y = top + 2; y < by - 2; y += 2) if (rim(lx, y) && !rim(lx + 3, y)) s++;
      if (s > bestScore) { bestScore = s; best = { ...b, x0: b.x0 + dx, y0: b.y0 + dy }; lastShift = [dx, dy]; }
      if (s >= maxScore * 0.95) break;
    }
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
      if (!onPlayerSide(l.x + 1, cell)) continue;
      for (const r of rights) {
        if (Math.abs(r.len - l.len) > 3 || Math.abs(r.top - l.top) > 3) continue;
        const width = r.x - l.x;
        // Zen has a right-side meter, while an actual versus board can end
        // directly at its right edge. Accept both frame styles.
        if (Math.min(Math.abs(width - 10 * cell), Math.abs(width - 10.8 * cell)) > 4) continue;
        // Versus adds a second vertical edge immediately left of the board
        // for incoming garbage. Both edge pairs have the same dimensions;
        // prefer the right-hand candidate at the same height and size.
        if (!best || l.len > best.len + 3 ||
            (Math.abs(l.len - best.len) <= 3 && Math.abs(l.top - best.top) <= 3 &&
             l.x > best.x && l.x - best.x < 1.2 * cell)) best = l;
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
    let n = 0, samples = 0, sr = 0, sg = 0, sb = 0;
    for (let y = cy - 1.2 * C; y < cy + 1.2 * C; y += 2)
      for (let x = cx - 2.2 * C; x < cx + 2.2 * C; x += 2) {
        const [r, g, b] = px(x, y), mx = Math.max(r, g, b), mn = Math.min(r, g, b);
        samples++;
        if (mx > 110 && mx - mn > 60) { n++; sr += r; sg += g; sb += b; }
      }
    if (n < 40) return null;
    // Four minos occupy only part of a preview slot. A nearly solid patch
    // of color is often scenery beside a misidentified multiplayer frame.
    if (n > 0.75 * samples) return undefined;
    return hueToPiece(hueOf(sr / n, sg / n, sb / n)) || undefined;
  }

  function readQueue() {
    const q = [];
    for (let k = 0; k < 5; k++) {
      const p = geo.wideMeter ? pieceAt(13.18, 2.56 + 3 * k) : pieceAt(13.35, 2.31 + 3 * k);
      if (!p) return null;
      q.push(p);
    }
    return q;
  }

  // The wider meter pushes Hold farther left. Sampling the normal slot
  // there would include the orange frame and turn a locked hold into an L.
  function holdCenter() {
    return geo.wideMeter ? [-3.95, 2.56] : [-2.65, 2.31];
  }

  function readHold() {
    return pieceAt(...holdCenter()) ?? null;
  }

  // Hold box: a piece letter, 'empty', or 'locked' (greyed: hold already used
  // for the current piece, contents not readable).
  function readHoldState() {
    const [hx, hy] = holdCenter();
    const p = pieceAt(hx, hy);
    if (p) return p;
    const { x0, y0, cell: C } = geo;
    const cx = x0 + hx * C, cy = y0 + hy * C;
    let grey = 0;
    // The gray incoming meter can border the hold box. Only the
    // interior can tell us that a gray held piece is actually present.
    for (let y = cy - 0.9 * C; y < cy + 0.9 * C; y += 2)
      for (let x = cx - 1.25 * C; x < cx + 1.25 * C; x += 2) {
        const [r, g, b] = px(x, y), mx = Math.max(r, g, b), mn = Math.min(r, g, b);
        if (mx > 38 && mx < 180 && mx - mn < 20) grey++;
      }
    return grey >= 0.12 * C * C ? 'locked' : 'empty';
  }

  // Find the falling piece: exactly 4 same-coloured cells near the top that
  // form that piece's shape. Returns its letter or null.
  function detectActive(expectedPiece = null, lastStep = null) {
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
      // Above the board, scenery can touch a newly spawned piece of the
      // same hue. Recover the spawn shape only if all four tile interiors
      // are distinctly brighter than the rest of that connected region.
      if (comp.length > 4 && comp.some(([r]) => r < 0)) {
        const ranked = comp.map(([r, c]) => ({
          r, c, brightness: Math.max(...px(x0 + (c + .5) * C, y0 + (r + .5) * C)),
        })).sort((a, b) => b.brightness - a.brightness);
        const threshold = ranked[4].brightness + 35;
        if (ranked[3].brightness < threshold) continue;
        const cells = ranked.slice(0, 4).map(({ r, c }) => [r, c]);
        const pose = poseOf(p, cells);
        if (!pose || pose.rot !== 0 || pose.bx !== SPAWN_X || pose.by < SPAWN_Y || pose.by > 0) continue;
        const bright = cells.every(([r, c]) => [[.25, .25], [.75, .25], [.25, .75], [.75, .75]].every(([dx, dy]) =>
          Math.max(...px(x0 + (c + dx) * C, y0 + (r + dy) * C)) >= threshold));
        if (bright) found.push({ p, cells, top: Math.min(...cells.map(([r]) => r)) });
      }
    }
    if (!found.length) return null;
    // After a verified input the piece can still be above the board but
    // off-center. Prefer its observed pose over a settled twin near spawn.
    if (lastStep) {
      const [, rot, bx, by] = lastStep;
      const moved = found.find(f => {
        if (f.p !== expectedPiece || f.top >= 0) return false;
        const pose = poseOf(f.p, f.cells);
        return pose && pose.rot === rot && pose.bx === bx && pose.by >= by;
      });
      if (moved) return moved;
    }
    // the falling piece has its grey ghost straight below it, or is still in
    // the spawn area; anything else is a piece of the stack that happens to
    // stand alone in its colour
    for (const f of found) { f.ghost = hasGhost(f.cells); f.floating = isFloating(f.cells); }
    // Above the board the page background shows through, and bright scenery
    // (orange trees read as an L, lightning) can form a tetromino shape. A
    // piece there is only trusted at its spawn pose; in the board any pose.
    const atSpawn = f => { const pose = poseOf(f.p, f.cells); return pose && pose.rot === 0 && pose.bx === SPAWN_X; };
    const live = found.filter(f => (!expectedPiece || f.p === expectedPiece) &&
      (f.ghost || f.top <= 1 || f.floating) && (f.top >= 0 || atSpawn(f)));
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
      if ((mx > 90 && mx - mn > 45) || (mn > 38 && mx - mn < 20)) n++;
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

  // The ghost is where the piece would land: the first spot straight down,
  // drawn as a grey outline over the dark board. Solid gray garbage passes the
  // gray test too, so a ghost cell must not look solid, and the search stops at
  // the first real block (a stack piece resting on garbage has no ghost).
  function hasGhost(cells) {
    const own = new Set(cells.map(([r, c]) => r + ',' + c));
    for (let dy = 1; dy < H; dy++) {
      if (cells.some(([r]) => r + dy >= H)) return false;
      const moved = cells.filter(([r, c]) => !own.has((r + dy) + ',' + c));
      if (moved.some(([r, c]) => cellFilled(r + dy, c))) return false;
      if (cells.every(([r, c]) => cellGrey(r + dy, c))) return true;
    }
    return false;
  }

  function matchesShape(p, cells) {
    const norm = cs => { const mr = Math.min(...cs.map(x => x[0])), mc = Math.min(...cs.map(x => x[1])); return cs.map(([r, c]) => (r - mr) + ',' + (c - mc)).sort().join(' '); };
    const target = norm(cells);
    return SHAPES[p].some(rot => norm(rot.map(([x, y]) => [y, x])) === target);
  }

  // A gray strip of scenery can show through the hole in a garbage row.
  // Require the same cell to be distinctly darker than all nine tiles at
  // two heights. An ambiguous or genuinely full row still fails validation.
  function garbageOpening(r) {
    const { x0, y0, cell } = geo;
    let opening = -1;
    for (const offset of [0.5, 0.2]) {
      const shades = Array.from({ length: W }, (_, c) => {
        const [red, green, blue] = px(x0 + (c + 0.5) * cell, y0 + (r + offset) * cell);
        return (red + green + blue) / 3;
      });
      const darkest = shades.indexOf(Math.min(...shades));
      if (opening >= 0 && darkest !== opening) return -1;
      if (shades.some((v, c) => c !== darkest && v - shades[darkest] < 10)) return -1;
      opening = darkest;
    }
    return opening;
  }

  function readBoard(active = null) {
    const { x0, y0, cell: C } = geo;
    const b = [], gray = [];
    for (let r = 0; r < H; r++) {
      const row = new Array(W).fill(0);
      let grays = 0;
      for (let c = 0; c < W; c++) {
        const cx = x0 + (c + 0.5) * C, cy = y0 + (r + 0.5) * C;
        let color = 0, flat = 0;
        for (const [dx, dy] of [[-3, -3], [3, -3], [0, 0], [-3, 3], [3, 3]]) {
          const [R, G, B] = px(cx + dx, cy + dy), mx = Math.max(R, G, B), mn = Math.min(R, G, B);
          // Default garbage has a solid gray center; the ghost's center is
          // dark (only its outline is gray). Sample the center, not edges.
          if (mx > 90 && mx - mn > 45) color++;
          else if (mn > 38 && mx - mn < 20) flat++;
        }
        row[c] = color + flat >= 3 ? 1 : 0;
        if (row[c] && flat > color) { row[c] = 2; grays++; }
        // The orange floor title can cross the stack and fill a real gap.
        // Its narrow strokes leave background visible inside the cell.
        if (row[c] === 1 && r >= 2 && r <= 6) {
          const [red, green, blue] = px(cx, cy);
          if (red >= 90 && red > green + 24 && red > blue + 24) {
            let dark = 0;
            for (const [dx, dy] of [[-.28, -.28], [.28, -.28], [-.28, .28], [.28, .28], [0, -.36], [0, .36]]) {
              if (Math.max(...px(cx + dx * C, cy + dy * C)) < 90) dark++;
            }
            if (dark >= 2) row[c] = 0;
          }
        }
      }
      // A dim horizontal stripe behind a colored stack can complete a fake
      // row. Actual garbage tiles have solid interiors and a lit upper edge.
      // Only discard the gray group if it shares the dim background and
      // several of its cells show empty space just inside their upper edges.
      if (grays >= 6 && grays <= W - 2 && row.every(Boolean)) {
        let darkTops = 0;
        for (let c = 0; c < W; c++) {
          if (row[c] !== 2) continue;
          const x = x0 + (c + 0.5) * C;
          const center = Math.max(...px(x, y0 + (r + 0.5) * C));
          const top = Math.max(...px(x, y0 + (r + 0.09) * C));
          if (center >= 60 || top > center + 8) { darkTops = 0; break; }
          if (top < 38) darkTops++;
        }
        if (darkTops >= grays / 2) {
          for (let c = 0; c < W; c++) if (row[c] === 2) row[c] = 0;
          grays = 0;
        }
      }
      b.push(row); gray.push(grays);
    }
    // Gray is garbage only in near-full rows rising from the floor (9 gray
    // cells and a hole). Gray anywhere else is an overlay drawn over the
    // board, such as Blitz's big translucent countdown, so it's left out.
    // Late Quick Play rounds add solid floor rows with ten dark, beveled
    // tiles and no garbage hole. Require both lit edges on every tile.
    let floorStart = H;
    while (floorStart > 0 && b[floorStart - 1].every(v => !v)) {
      const y = y0 + (floorStart - 1) * C;
      const solid = b[floorStart - 1].every((_, c) => {
        const x = x0 + c * C, center = px(x + .5 * C, y + .5 * C);
        const light = Math.max(...center);
        if (light < 17 || light > 42 || light - Math.min(...center) > 12) return false;
        return Math.min(...px(x + .09 * C, y + .5 * C)) >= light + 7 &&
               Math.min(...px(x + .5 * C, y + .09 * C)) >= light + 7;
      });
      if (!solid) break;
      b[--floorStart].fill(1);
    }
    if (floorStart < H) b.floorStart = floorStart;
    let g = floorStart - 1;
    while (g >= 0 && gray[g] >= 6) g--;
    for (let r = H - 1; r > g; r--) {
      if (gray[r] !== W) continue;
      const hole = garbageOpening(r);
      if (hole >= 0) b[r][hole] = 0;
    }
    for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) b[r][c] = b[r][c] === 1 || (b[r][c] === 2 && r > g) ? 1 : 0;
    // Garbage can push settled blocks into the spawn rows. Remove only the
    // observed falling piece before checking for disconnected blocks.
    if (active) for (const [r, c] of active.cells) if (r >= 0 && r < H) b[r][c] = 0;
    // nothing can float above an empty row (line clears leave none), so a few
    // cells up there are overlays such as the B2B/combo badge covering column 0.
    // A whole stack above one is a misread row (a garbage row sliding in), not
    // an empty board: report the frame as unreadable.
    let r = H - 1;
    while (r >= 0 && b[r].some(v => v)) r--;
    let above = 0;
    for (let y = r - 1; y >= 0; y--) above += b[y].reduce((n, v) => n + v, 0);
    if (above > 6) { state.badRead = { why: 'row', rows: b.map(r => r.join('')), geo: { ...geo } }; return null; }
    for (let y = r - 1; y >= 0; y--) b[y].fill(0);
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
      const bxMin = -Math.min(...xs), bxMax = W - 1 - Math.max(...xs);
      const columns = [];
      for (let x = bxMin; x <= bxMax; x++) {
        const masks = rows.map(([, mask]) => x < 0 ? mask >>> -x : mask << x);
        const signature = masks.reduce((key, mask, j) => key + mask * 2 ** (10 * (3 - j)), 0);
        columns.push({ masks, signature });
      }
      return { bxMin, bxMax, columns, top: rows[0][0], bottom: rows[rows.length - 1][0] };
    });
  }

  function fitsS(b, masks, top) {
    if (top + masks.length > H) return false;
    for (let i = Math.max(0, -top); i < masks.length; i++) {
      if (b[top + i] & masks[i]) return false;
    }
    return true;
  }

  // SRS+ kicks as TETR.IO uses them (from TETR.IO engine re-implementations).
  // Keyed "<from><to>", [dx, dy] with y pointing down; (0,0) is tried first.
  const K = t => Object.fromEntries(Object.entries(t).map(([k, v]) => [k, [[0, 0], ...v]]));
  const KICKS = K({
    '01': [[-1,0],[-1,-1],[0,2],[-1,2]], '10': [[1,0],[1,1],[0,-2],[1,-2]], '12': [[1,0],[1,1],[0,-2],[1,-2]], '21': [[-1,0],[-1,-1],[0,2],[-1,2]],
    '23': [[1,0],[1,-1],[0,2],[1,2]], '32': [[-1,0],[-1,1],[0,-2],[-1,-2]], '30': [[-1,0],[-1,1],[0,-2],[-1,-2]], '03': [[1,0],[1,-1],[0,2],[1,2]],
    '02': [[0,-1],[1,-1],[-1,-1],[1,0],[-1,0]], '13': [[1,0],[1,-2],[1,-1],[0,-2],[0,-1]], '20': [[0,1],[-1,1],[1,1],[-1,0],[1,0]], '31': [[-1,0],[-1,-2],[-1,-1],[0,-2],[0,-1]],
  });
  const I_KICKS = K({
    '01': [[1,0],[-2,0],[-2,1],[1,-2]], '10': [[-1,0],[2,0],[-1,2],[2,-1]], '12': [[-1,0],[2,0],[-1,-2],[2,1]], '21': [[-2,0],[1,0],[-2,-1],[1,2]],
    '23': [[2,0],[-1,0],[2,-1],[-1,2]], '32': [[1,0],[-2,0],[1,-2],[-2,1]], '30': [[1,0],[-2,0],[1,2],[-2,-1]], '03': [[-1,0],[2,0],[2,1],[-1,-2]],
    '02': [[0,-1]], '13': [[1,0]], '20': [[0,1]], '31': [[-1,0]],
  });
  // inputs: index = move code
  const MOVES = [null, 'left', 'right', 'cw', 'ccw', 'flip', 'soft'];
  const ROT_BY = { 3: 1, 4: 3, 5: 2 };
  const KICK_LIST = {};   // piece -> code -> rot -> kicks
  for (const p of Object.keys(SHAPES)) {
    KICK_LIST[p] = {};
    for (const code of [3, 4, 5]) KICK_LIST[p][code] = [0, 1, 2, 3].map(r => (p === 'I' ? I_KICKS : KICKS)['' + r + (r + ROT_BY[code]) % 4]);
  }
  // T-spin corners relative to the T's box, and the two "front" ones per rotation
  const T_CORNERS = [[0, 0], [2, 0], [0, 2], [2, 2]];
  const T_FRONT = [[0, 1], [1, 3], [2, 3], [0, 2]];

  // BFS over (rot, bx, by) from spawn. No gravity: the piece only moves down
  // by soft drop (instant, i.e. TETR.IO SDF = ∞; perform() waits for it anyway).
  // Every reached state can be hard-dropped; each distinct landing keeps its
  // shortest input path (finesse for free).
  const BXO = 4, BYO = 6, BXN = 18, BYN = 30, NS = 4 * BYN * BXN;
  const sSeen = new Int32Array(NS), sPrev = new Int32Array(NS), sMove = new Uint8Array(NS), sKick = new Uint8Array(NS);
  const qR = new Int8Array(NS), qX = new Int8Array(NS), qY = new Int8Array(NS), qI = new Int32Array(NS);
  let sGen = 0;
  const enc = (r, x, y) => (r * BYN + y + BYO) * BXN + x + BXO;
  const fitsP = (b, P, bx, by) => bx >= P.bxMin && bx <= P.bxMax && by >= -BYO &&
    fitsS(b, P.columns[bx - P.bxMin].masks, by + P.top);

  function placementsB(b, piece, start, wantPath) {
    const Ps = PIECE[piece], nr = Ps.length, gen = ++sGen, kl = KICK_LIST[piece];
    const r0 = start ? start.rot % nr : 0, x0 = start ? start.bx : SPAWN_X, y0 = start ? start.by : SPAWN_Y;
    if (!fitsP(b, Ps[r0], x0, y0)) return [];
    let head = 0, tail = 0;
    const visit = (r, x, y, from, move, kick) => {
      const i = enc(r, x, y);
      if (sSeen[i] === gen) return;
      sSeen[i] = gen; sPrev[i] = from; sMove[i] = move; sKick[i] = kick;
      qR[tail] = r; qX[tail] = x; qY[tail] = y; qI[tail++] = i;
    };
    visit(r0, x0, y0, -1, 0, 0);
    const out = [], keys = new Map();
    let stackTop = 0;
    while (stackTop < H && !b[stackTop]) stackTop++;
    const use180 = CFG.use180;
    while (head < tail) {
      const r = qR[head], x = qX[head], y = qY[head], i = qI[head++], P = Ps[r];
      if (fitsP(b, P, x - 1, y)) visit(r, x - 1, y, i, 1, 0);
      if (fitsP(b, P, x + 1, y)) visit(r, x + 1, y, i, 2, 0);
      if (nr > 1) for (let code = 3; code <= 5; code++) {
        if (code === 5 && !use180) continue;
        const nrot = (r + ROT_BY[code]) % 4, NP = Ps[nrot], ks = kl[code][r];
        for (let k = 0; k < ks.length; k++) {
          const nx = x + ks[k][0], ny = y + ks[k][1];
          if (fitsP(b, NP, nx, ny)) { visit(nrot, nx, ny, i, code, k); break; }
        }
      }
      const { masks, signature } = P.columns[x - P.bxMin];
      // Skip the empty space above the stack. Tucks already below it still
      // start at their actual pose.
      let ly = Math.max(y, stackTop - P.bottom - 1);
      while (fitsS(b, masks, ly + P.top + 1)) ly++;
      if (ly !== y && CFG.tucks) visit(r, x, ly, i, 6, 0);

      // hard drop from here
      let spin = 0;
      if (piece === 'T' && ly === y && sMove[i] >= 3 && sMove[i] <= 5) {
        const filled = ([cx, cy]) => { const X = x + cx, Y = y + cy; return X < 0 || X >= W || Y >= H || (Y >= 0 && (b[Y] >> X) & 1); };
        const c = T_CORNERS.map(filled);
        if (c[0] + c[1] + c[2] + c[3] >= 3) spin = (c[T_FRONT[r][0]] && c[T_FRONT[r][1]]) || sKick[i] === 4 ? 2 : 1;
      }
      const top = ly + P.top;
      const key = (top + BYO) * 2 ** 40 + spin * 2 ** 46 + signature;
      if (keys.has(key)) continue;
      keys.set(key, 1);
      if (top < 0) continue;
      const nb = b.slice();
      for (let j = 0; j < masks.length; j++) nb[top + j] |= masks[j];
      // cells left empty right under the piece (new overhangs)
      let over = 0;
      for (let j = 0; j < masks.length; j++) {
        const below = top + j + 1;
        if (below < H) for (let v = masks[j] & ~nb[below]; v; v &= v - 1) over++;
      }
      let lines = 0;
      for (let yy = H - 1, w = H - 1; yy >= 0; yy--) {
        if (nb[yy] === FULL && b[yy] !== FULL) { lines++; continue; }
        nb[w--] = nb[yy];
        if (yy === 0) while (w >= 0) nb[w--] = 0;
      }
      if (lines) for (let yy = 0; yy < lines; yy++) nb[yy] = 0;
      const pl = { rot: r, bx: x, by: ly, board: nb, lines, spin, over };
      if (wantPath) {
        // inputs from start to here; each step remembers the pose it leads to
        const path = [];
        for (let s = i; sPrev[s] >= 0; s = sPrev[s]) {
          const rr = Math.floor(s / (BYN * BXN)), rest = s % (BYN * BXN);
          path.push([MOVES[sMove[s]], rr, rest % BXN - BXO, Math.floor(rest / BXN) - BYO]);
        }
        pl.path = path.reverse();
      }
      out.push(pl);
    }
    return out;
  }

  // Board features shared by evaluation and line valuation.
  function feats(b) {
    const h = new Array(W).fill(0);
    let holes = 0, covered = 0, holeRows = 0, seen = 0;
    const above = new Array(W).fill(0);
    for (let y = 0; y < H; y++) {
      const r = b[y];
      if (!seen && !r) continue;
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

  // The best T-spin double slot: room for a T pointing down (3 cells, plus
  // the stem under the middle), blocks under both arms, an overhang above
  // exactly one arm and open sky above the other, so the T can rotate in.
  // That's a full T-spin by the 3-corner rule. Worth w.tslot[n], where n is
  // how many of its two rows the T would complete, so the search builds slots
  // before they're ready.
  function tSlotValue(b, h) {
    const ts = CFG.w.tslot;
    let best = 0, y = 0;
    while (y < H && !b[y]) y++;
    for (y = Math.max(1, y + 1); y < H - 1; y++) {
      const above = b[y - 1], top = b[y], stem = b[y + 1];
      for (let x = 1; x < W - 1; x++) {
        const three = 7 << (x - 1), arms = 5 << (x - 1), one = 1 << x;
        if ((top & three) || (stem & one) || (stem & arms) !== arms || (above & one)) continue;
        const l = (above >> (x - 1)) & 1, r = (above >> (x + 1)) & 1;
        if (l === r || h[x] > H - y - 2 || h[l ? x + 1 : x - 1] > H - y - 1) continue;
        const v = ts[((top | three) === FULL) + ((stem | one) === FULL)];
        if (v > best) best = v;
      }
    }
    return best;
  }

  function evaluateB(b, tspins = false) {
    const w = CFG.w, f = feats(b), h = f.h, flex = tspins && w.flexWell;
    let well = CFG.well;
    if (flex) for (let x = 0; x < W; x++) if (h[x] < h[well] || (h[x] === h[well] && w.wellCol[x] > w.wellCol[well])) well = x;
    let s = w.hole * f.holes + w.covered * f.covered + w.holeRow * f.holeRows;
    if (tspins && (w.tslot[0] || w.tslot[1] || w.tslot[2])) s += tSlotValue(b, h);
    // blocks in the well column above its floor (a flexible well is the
    // lowest column, so it never has any: prefer some columns instead)
    s += flex ? w.wellCol[well] : w.wellBlock * h[well];
    // rows full except the well, counted up from the well's floor
    let ready = 0;
    for (let y = H - 1 - h[well]; y >= 0; y--) {
      if ((b[y] | (1 << well)) !== FULL || (b[y] >> well) & 1) break;
      ready++;
    }
    s += (flex ? w.flexReady : w.ready) * Math.min(ready, 4);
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
  // `style`: 'tetris' (Instant) and 'mixed' (human styles) skip the
  // perfect-clear bonus. 'mixed' values doubles and triples as real clears.
  function lineValueB(lines, a, b, spin, pressure = 0, style = null) {
    if (!lines) return 0;
    if (!style && CFG.w.perfectClear && b.every(row => row === 0)) {
      return CFG.w.perfectClear + (spin === 2 ? CFG.w.tspin[lines] : lines === 4 ? CFG.w.tetris : 0);
    }
    if (spin === 2) return CFG.w.tspin[lines];   // full T-spin: keeps back-to-back, strong attack
    if (style === 'mixed' && lines >= 2) return CFG.w.mixed[lines];
    if (lines === 4) return CFG.w.tetris;
    // When the versus meter shows imminent red garbage, a double or triple
    // can cancel attack; don't insist on preserving a Tetris-only stack.
    if (pressure && lines >= 2) return 20 * lines;
    // Incoming garbage is about to raise the stack: count it toward height.
    const fa = feats(a), maxh = Math.max(...fa.h) + CFG.w.pressureHeight * pressure;
    if (maxh >= CFG.w.burnOkFrom) return CFG.w.burnOk * lines;
    if (fa.holeRows >= CFG.w.digFrom) { const fb = feats(b); if (fb.holes < fa.holes) return CFG.w.dig * lines; }
    return style === 'mixed' ? CFG.w.mixed[1] : CFG.w.burn;
  }

  // TETR.IO multiplayer attack (custom-room defaults), shared with the local
  // referee: base lines, +1 per attack while back-to-back, combo multiplier
  // rounded down, and Surge: from a B2B streak of 4 the streak's level is
  // released as extra attack when it breaks. Returns [attack, b2b, combo].
  const ALL_CLEAR = 5;   // Season 2 value; it was 10 in Season 1
  function attackFor(lines, spin, perfect, b2b, combo) {
    if (!lines) return [0, b2b, -1];
    combo++;
    let attack = spin === 2 ? [0, 2, 4, 6][lines] : [0, 0, 1, 2, 4][lines], surge = 0;
    if (lines === 4 || spin || perfect) {
      if (++b2b >= 1) attack += 1;
    } else {
      if (b2b >= 4) surge = b2b;
      b2b = -1;
    }
    attack = attack ? Math.floor(attack * (1 + 0.25 * combo)) : combo >= 2 ? Math.floor(Math.log(1 + 1.25 * combo)) : 0;
    return [attack + surge + (perfect ? ALL_CLEAR : 0), b2b, combo];
  }

  const stackHeight = b => { let y = 0; while (y < H && !b[y]) y++; return H - y; };

  // Options for one turn: place the current piece, or swap via hold.
  function turnOptions(cur, hold, queue, qi, canHold) {
    const opts = [{ piece: cur, hold, useHold: false, qUsed: 0 }];
    if (!canHold) return opts;
    if (hold) { if (hold !== cur) opts.push({ piece: hold, hold: cur, useHold: true, qUsed: 0 }); }
    else if (queue[qi]) opts.push({ piece: queue[qi], hold: cur, useHold: true, qUsed: 1 });
    return opts;
  }

  // On a low stack, only a few piece counts can fill a whole number of rows.
  // Search those finishes separately so the normal beam cannot discard a
  // winning setup just because it blocks the usual right-hand well.
  function perfectClearMove(board, cur, hold, queue, canHold, start, pressure, openings) {
    const firstRow = board.findIndex(row => row !== 0);
    if (firstRow < H - 4 || !CFG.w.perfectClear) return null;
    let occupied = 0;
    for (let y = firstRow; y < H; y++) {
      for (let mask = board[y]; mask; mask &= mask - 1) occupied++;
    }
    const horizon = Math.min(pressure ? 1 : 3, CFG.depth, 1 + queue.length);
    let remaining = 1;
    while (remaining <= horizon && (occupied + 4 * remaining) % W) remaining++;
    const rows = (occupied + 4 * remaining) / W;
    if (remaining > horizon || rows < H - firstRow) return null;

    let budget = 120;
    function finish(b, piece, held, qi, left, rowsLeft, first) {
      if (!piece || budget-- <= 0) return null;
      const root = left === remaining;
      for (const o of (root && openings) || turnOptions(piece, held, queue, qi, canHold)) {
        const moves = o.moves || placementsB(b, o.piece, root && !o.useHold ? start : null, root);
        for (const a of moves) {
          const nextRows = rowsLeft - a.lines;
          if (a.board.some((row, y) => row && y < H - nextRows)) continue;
          const move = first || { ...a, piece: o.piece, useHold: o.useHold, qUsed: o.qUsed, holdAfter: o.hold };
          if (left === 1) return move; // No occupied row can remain by area conservation.
          const next = qi + o.qUsed;
          const win = finish(a.board, queue[next], o.hold, next + 1, left - 1, nextRows, move);
          if (win) return win;
          if (budget <= 0) return null;
        }
      }
      return null;
    }
    return finish(board, cur, hold, 0, remaining, rows, null);
  }

  // Beam search over the current piece + the visible queue (with hold).
  // `start` = the current piece's pose when it isn't at spawn (after a resync).
  // `style` 'tetris' (Instant): the plain Tetris stacker, with no perfect-clear
  // hunt and no discount on later clears. It burns lines only to dig, to
  // survive a tall stack, or to cancel incoming garbage.
  // `style` 'mixed' (human styles): doubles and triples count as real clears.
  // `limits` ({ depth, beam }) narrows the lookahead for weaker skill levels.
  // `chain` ({ b2b, combo }): the current back-to-back streak and combo.
  function bestMoveB(b, cur, hold, queue, canHold = true, start = null, pressure = 0, vary = false, style = null, limits = null, chain = null) {
    const w = CFG.w, tetrisOnly = style === 'tetris', attackModel = !style && w.attackModel;
    const finish = !style && perfectClearMove(b, cur, hold, queue, canHold, start, pressure, limits?.openings);
    if (finish) return { ...finish, score: w.perfectClear };
    let beam = [{ b, cur, hold, qi: 0, acc: 0, first: null, b2b: chain?.b2b ?? -1, combo: chain?.combo ?? -1, pend: pressure }];
    let last = null;
    const depth = Math.min(limits?.depth ?? CFG.depth, 1 + queue.length), width = limits?.beam ?? CFG.beam;
    for (let d = 0; d < depth; d++) {
      const kids = new Map();
      for (const n of beam) {
        if (!n.cur) continue;
        for (const o of (d === 0 && limits?.openings) || turnOptions(n.cur, n.hold, queue, n.qi, canHold)) {
          for (const a of o.moves || placementsB(n.b, o.piece, d === 0 && !o.useHold ? start : null, d === 0)) {
            let clearValue, b2b = n.b2b, combo = n.combo, pend = n.pend;
            if (attackModel) {
              const sent = attackFor(a.lines, a.spin, a.lines > 0 && !a.board[H - 1], b2b, combo);
              b2b = sent[1]; combo = sent[2]; pend = Math.max(0, pend - sent[0]);
              const risky = stackHeight(n.b) + n.pend >= w.dangerFrom;
              clearValue = w.atk * sent[0] + (risky ? w.dangerLine * a.lines : a.lines && b2b < 0 ? w.plain : 0) +
                (a.spin === 2 && a.lines ? w.spinBonus : 0);
            } else {
              clearValue = lineValueB(a.lines, n.b, a.board, a.spin, tetrisOnly || d === 0 ? pressure : 0, style);
            }
            // Sending on this lock can cancel garbage before it rises. Break
            // the old tie between attacking now and postponing for five turns.
            const attackValue = clearValue > 0 && !tetrisOnly ? clearValue / (1 + 0.18 * d) : clearValue;
            const acc = n.acc + attackValue + w.overhang * a.over;
            const qi = n.qi + o.qUsed;
            let score = acc + evaluateB(a.board, !style) + (o.hold === 'I' ? w.holdI : 0);
            if (attackModel) {
              const over = stackHeight(a.board) + pend - w.dangerFrom;
              score += (b2b >= 0 ? (w.b2bAlive + w.b2bLevel * Math.min(b2b, 8)) * (over >= 0 ? w.dangerB2b : 1) : 0) +
                w.pending * pend + (over > 0 ? w.danger * over * over : 0);
            }
            const key = a.board.join(',') + o.hold + qi;
            const old = kids.get(key);
            if (old && old.score >= score) continue;
            kids.set(key, {
              b: a.board, cur: queue[qi], hold: o.hold, qi: qi + 1, acc, score, b2b, combo, pend,
              first: n.first || { rot: a.rot, bx: a.bx, by: a.by, board: a.board, lines: a.lines, spin: a.spin, path: a.path, piece: o.piece, useHold: o.useHold, qUsed: o.qUsed, holdAfter: o.hold },
            });
          }
        }
      }
      if (!kids.size) break;
      beam = [...kids.values()].sort((x, y) => y.score - x.score).slice(0, width);
      last = beam;
    }
    if (!last) return null;
    const best = last[0];
    if (vary && !pressure && b.slice(0, H - w.tallFrom + 1).every(row => !row)) {
      // Many beam entries share the same first move. Compare the strongest
      // continuation of each distinct opening before choosing a runner-up.
      const seen = new Set([best.first]);
      const strongest = feats(best.first.board);
      for (const candidate of last) {
        if (best.score - candidate.score > (limits?.alternateGap ?? 45)) break;
        if (seen.has(candidate.first)) continue;
        seen.add(candidate.first);
        const next = candidate.first;
        if ((!limits?.alternateGap && candidate.score === best.score) || next.lines < best.first.lines ||
            (best.first.lines && next.spin < best.first.spin) ||
            next.board.every((row, i) => row === best.first.board[i])) continue;
        const features = feats(next.board);
        if (features.holes > strongest.holes || Math.max(...features.h) > Math.max(...strongest.h) + 1) continue;
        return { ...next, score: candidate.score, alternate: true };
      }
    }
    // Timing hint only. Different continuations of one landing are not a choice.
    const closeCall = last.some(c => best.score - c.score <= 8 && c.first !== best.first &&
      c.first.board.some((row, i) => row !== best.first.board[i]));
    return { ...best.first, score: best.score, closeCall };
  }

  // Array-board wrappers (screen reader / simulator use 0/1 rows).
  function bestMove(board, cur, hold, queue, canHold = true, start = null, pressure = 0, vary = false, style = null, limits = null, chain = null) {
    const m = bestMoveB(toBits(board), cur, hold, queue, canHold, start, pressure, vary, style, limits, chain);
    return m && { ...m, board: fromBits(m.board) };
  }
  function evaluate(board, tspins = false) { return evaluateB(toBits(board), tspins); }

  // ---------------------------------------------------------------------------
  // Skill: the Humanness slider sets how well and how fast the bot plays.
  // `bot` is 100 minus the human percentage. Speeds follow TETR.IO Tetra
  // League averages: about 2 pieces/s at 10% human (S to SS rank), 0.9 at
  // 50% (around B), 0.4 at 90% (slower than the average D player).
  //   human%, ms/piece, hard-drop share, holes/piece, second guesses/piece,
  //   lookahead depth, beam width, min ms between inputs (so each shift and
  //   turn is visible instead of the piece jumping to its column)
  // ---------------------------------------------------------------------------
  const SKILL = [
    [0,     0, 1,    0,    0,    6, 40,   0],
    [10,  500, 1,    0,    0.03, 6, 40,  90],
    [50, 1100, 0.15, 0.04, 0.12, 3, 12, 170],
    [90, 2500, 0,    1/15, 0.25, 1, 4,  260],   // mistakes: at most 1 piece in 15
    [100, 3000, 0,   1/15, 0.3,  1, 4,  300],
  ];
  function skill(bot) {
    const human = 100 - bot;
    let i = 0;
    while (i < SKILL.length - 2 && human > SKILL[i + 1][0]) i++;
    const a = SKILL[i], b = SKILL[i + 1], t = (human - a[0]) / (b[0] - a[0]);
    const at = k => a[k] + (b[k] - a[k]) * t;
    return {
      human, moveMs: at(1), thinkRate: at(4), stepMs: at(7),
      hardShare: CFG.rates.hardDrop === null ? (human <= 10 ? 1 : at(2)) : CFG.rates.hardDrop / 100,
      holeRate: CFG.rates.mistake === null ? at(3) : CFG.rates.mistake / 100,
      limits: { depth: Math.round(at(5)), beam: Math.round(at(6)) },
      // Perfect and good play: Tetrises, back-to-back, perfect clears and
      // early attacks to cancel garbage. Below that: doubles and triples.
      style: human <= 20 ? null : 'mixed',
      label: human === 0 ? 'Perfect play' : human <= 30 ? 'Good player' : human <= 70 ? 'Decent player' : 'Bad player',
    };
  }
  const moveTime = bot => skill(bot).moveMs;
  const paceLabel = bot => bot === 100 ? 'Full speed' : (moveTime(bot) / 1000).toFixed(2) + ' s/piece';
  const strategyLabel = bot => (100 - bot) + '% human · ' + skill(bot).label;

  // Roll once per opportunity. Restrict only the current move, including
  // the perfect-clear search. Later pieces still get their own decision.
  function spinChoices(bits, piece, hold, queue, canHold, pose, random) {
    const options = turnOptions(piece, hold, queue, 0, canHold);
    if (!options.some(o => o.piece === 'T')) return null;
    for (const o of options) o.moves = placementsB(bits, o.piece, o.useHold ? null : pose, true);
    const clears = m => m.spin && m.lines;
    const take = options.some(o => o.moves.some(clears)) && random() < CFG.rates.tSpin / 100;
    const openings = options.map(o => ({ ...o, moves: o.moves.filter(m => take ? clears(m) : !m.spin) }));
    // If every legal move spins, keep playing instead of returning no move.
    return { openings: openings.some(o => o.moves.length) ? openings : options, take };
  }

  function createPlanner(random = Math.random) {
    let credit = 0, threshold = 0.8 + random() * 0.4;
    return {
      choose(board, piece, hold, queue, canHold, pose, bot, pressure = 0, chain = null) {
        const s = skill(bot), bits = toBits(board), before = feats(bits);
        // Occasionally consider a near-tie on a low, clean board.
        const vary = CFG.rates.mistake !== 0 && s.human > 0 && !pressure && before.holes === 0 && Math.max(...before.h) < 7 && random() < 0.02;
        if (vary) s.limits.alternateGap = 8;
        const spins = CFG.rates.tSpin === null ? null : spinChoices(bits, piece, hold, queue, canHold, pose, random);
        if (spins) s.limits.openings = spins.openings;
        const safe = !spins?.take && !pressure && Math.max(...before.h) < 10;
        const due = safe && s.holeRate > 0 && (CFG.rates.mistake === null
          ? s.style === 'mixed' && credit + s.holeRate >= threshold
          : random() < s.holeRate);
        if (due) {
          // A deliberate mistake: the tidiest placement that covers one cell.
          let slip = null;
          for (const { moves, ...option } of spins?.openings || turnOptions(piece, hold, queue, 0, canHold)) {
            for (const m of moves || placementsB(bits, option.piece, option.useHold ? null : pose, true)) {
              const f = feats(m.board), height = Math.max(...f.h);
              const gain = f.holes - before.holes;
              if (gain !== 1 || height >= 11) continue;
              let roughness = 0;
              for (let x = 1; x < W; x++) roughness += (f.h[x] - f.h[x-1]) ** 2;
              const score = 85 * m.lines - 900 * f.holes - 12 * f.covered - 4 * roughness - 6 * height - m.path.length;
              if (!slip || score > slip.score) slip = { ...option, ...m, score, mistake:true, holeGain:gain, holdAfter:option.hold };
            }
          }
          if (slip) return { ...slip, board:fromBits(slip.board) };
        }
        const move = bestMove(board, piece, hold, queue, canHold, pose, pressure, vary, s.style, s.limits, chain);
        return move && { ...move, holeGain: feats(toBits(move.board)).holes - before.holes };
      },
      locked(bot, holeGain) {
        const rate = CFG.rates.mistake === null ? skill(bot).holeRate : 0;
        if (!rate) {
          credit = 0;
        } else if (holeGain > 0) {
          credit = 0;
          threshold = 0.8 + random() * 0.4;
        } else {
          credit = Math.min(threshold, credit + rate);
        }
      }
    };
  }

  if (soloEngine) {
    window.soloEngine = { SHAPES, bestMove, KICK_LIST, createPlanner, skill, moveTime, paceLabel, strategyLabel, routes(board, piece, pose) {
      return placementsB(toBits(board), piece, pose, true);
    } };
    return;
  }

  // The local match referee uses the same reachable placements as the live bot.
  if (typeof window === 'undefined' && typeof module !== 'undefined') {
    function legalMoves(board, cur, hold, queue) {
      const bits = toBits(board);
      return turnOptions(cur, hold, queue, 0, true).flatMap(option =>
        placementsB(bits, option.piece, null, true).map(move => ({
          ...option, ...move, board: fromBits(move.board), holdAfter: option.hold,
        }))
      );
    }
    module.exports = { CFG, SHAPES, bestMove, evaluate, attackFor, legalMoves, trialRoute, useNaturalLock, createPlanner, skill };
    return;
  }

  // ---------------------------------------------------------------------------
  // Input
  // ---------------------------------------------------------------------------
  // Measure only unexpected timer delay. Intentional timing and speed caps
  // do not count as lag. Unwind through the keyup handlers before resyncing.
  const stallMs = 180;
  class FrameStall extends Error {
    constructor(late) { super('Delayed game input'); this.late = Math.round(late); }
  }
  async function sleep(ms, since = performance.now()) {
    const due = since + ms;
    await new Promise(resolve => setTimeout(resolve, ms));
    const late = performance.now() - due;
    if (late >= stallMs && state.on && window.__tbotId === myId) throw new FrameStall(late);
  }

  function fire(type, k) {
    const ev = new KeyboardEvent(type, { key: k.key, code: k.code, keyCode: k.keyCode, which: k.keyCode, bubbles: true, cancelable: true });
    const target = badge?.contains(document.activeElement) ? document.body : document.activeElement;
    (target || document.body).dispatchEvent(ev);
  }

  // Keep timing draws separate from the planner's and trial routes' Math.random().
  const timingSample = new Uint32Array(1);
  function timingOffset(radius) {
    if (!radius) return 0;
    const roll = crypto.getRandomValues(timingSample)[0] / 2 ** 32;
    return Math.floor(roll * (2 * radius + 1)) - radius;
  }

  // Key events sent back to back in one task get lost (misdrops), and so do
  // busy-waited ones: the game needs the event loop between events, so the
  // minimum is a setTimeout(0) (~4 ms) per event.
  async function tap(name, spread = 0) {
    const k = CFG.keys[name];
    // Center zero-delay taps around the browser's ~4 ms timer floor.
    const delay = base => Math.max(base, spread) + timingOffset(spread);
    const hold = delay(CFG.keyHoldMs), gap = delay(CFG.keyGapMs);
    const pressed = performance.now();
    fire('keydown', k);
    try {
      await sleep(hold, pressed);
    } finally {
      fire('keyup', k);
    }
    await sleep(gap);
  }

  // Does the screen show piece `p` exactly on these board cells?
  function showsPiece(p, rot, bx, by) {
    const { x0, y0, cell: C } = geo;
    for (const [cx, cy] of SHAPES[p][rot]) {
      const r = by + cy, c = bx + cx;
      if (r < 0) continue;
      let hit = 0;
      for (const [dx, dy] of [[-3, -3], [3, -3], [0, 0], [-3, 3], [3, 3]]) {
        const [R, G, B] = px(x0 + (c + 0.5) * C + dx, y0 + (r + 0.5) * C + dy);
        if (Math.max(R, G, B) > 110 && Math.max(R, G, B) - Math.min(R, G, B) > 60 && hueToPiece(hueOf(R, G, B)) === p) hit++;
      }
      if (hit < 3) return false;
    }
    return true;
  }

  // Soft drop: hold the key until the piece shows up where it lands (instant
  // with SDF = ∞). Returns false if it never got there. A slow soft drop
  // (SDF not maxed) turns tucks off: a tuck that starts mid-air misdrops.
  async function softDrop(p, rot, bx, by, q, qUsed) {
    const k = CFG.keys.soft, t0 = performance.now();
    fire('keydown', k);
    let ok = false;
    try {
      await sleep(CFG.keyHoldMs, t0);
      do {
        if (!state.on || window.__tbotId !== myId) return false;
        if (grabFrame() && geo) {
          const preview = readQueue();
          // A natural lock can spawn the next piece while Down is held.
          // Release it before that piece falls into the previous target.
          if (preview && !shiftedBy(q, preview, qUsed) &&
              shiftedBy(q, preview, qUsed + 1)) {
            trace('softLock', { p });
            return false;
          }
          if (showsPiece(p, rot, bx, by)) { ok = true; break; }
        }
        await sleep(8);
      } while (performance.now() - t0 < CFG.softWaitMs);
    } finally {
      fire('keyup', k);
    }
    const ms = performance.now() - t0;
    trace('soft', { ms: Math.round(ms), ok });
    // One slow drop can be a frame hiccup or gravity; only 3 in a row turn tucks off.
    if (ok && ms <= CFG.slowSoftMs + CFG.keyHoldMs) state.slowSoft = 0;
    else if (++state.slowSoft >= 3) {
      CFG.tucks = false;
      trace('slowSoft', { p, rot, bx, by, ms: Math.round(ms), ok });
      console.warn('[bot] soft drop is slow: set Config > Handling > SDF to max to enable tucks/spins');
    }
    await sleep(CFG.keyGapMs);
    return ok;
  }

  // Try a different orientation and, when possible, an adjacent column.
  // Keep room below both poses so the return inputs need no wall or floor kick.
  function trialRoute(board, move, start, pressure) {
    const poses = PIECE[move.piece];
    if (pressure || poses.length === 1 || board.slice(0, H - CFG.w.tallFrom + 1).some(row => row.some(Boolean))) return null;
    const { rot, bx, by } = start || { rot: 0, bx: SPAWN_X, by: SPAWN_Y };
    const cw = Math.random() < 0.5;
    const trial = (rot + (cw ? 1 : 3)) % 4;
    const bits = toBits(board);
    const clear = (r, x) => [0, 1, 2].every(dy => fitsP(bits, poses[r], x, by + dy));
    if (!clear(rot, bx) || !clear(trial, bx)) return null;
    const step = move.bx === bx ? (Math.random() < 0.5 ? -1 : 1) : Math.sign(bx - move.bx);
    const out = [cw ? 'cw' : 'ccw'], back = [cw ? 'ccw' : 'cw'];
    if (clear(trial, bx + step)) {
      out.push(step < 0 ? 'left' : 'right');
      back.unshift(step < 0 ? 'right' : 'left');
    }
    return { out, back };
  }

  // Weaker skill levels let the lock delay run out instead of hard dropping:
  // a good player always hard drops, a bad one never does.
  function useNaturalLock(hardShare) {
    return hardShare < 1 && Math.random() >= hardShare;
  }

  // Try one neighboring lane only after the planned approach is complete.
  // Recheck the piece on both sides of the reversal before committing to a drop.
  let nextCorrection = 8;
  // A freeze can leave a shifted piece above row zero in a low-gravity game.
  // This hint only identifies pixels to check, never a move to replay.
  let lastAirInput = null;
  async function reconsider(move, board, q, bot, spread) {
    const { piece, rot, bx, by } = move;
    const live = () => state.on && state.cur && window.__tbotId === myId && bot === CFG.botPercent;
    const refresh = () => live() && grabFrame() && geo && shiftedBy(q, readQueue(), move.qUsed);
    const observe = x => {
      const act = detectActive(piece, [null, rot, x, SPAWN_Y]);
      const pose = act && poseOf(piece, act.cells);
      return pose && pose.rot === rot && pose.bx === x ? pose : null;
    };
    // The final airborne step just verified the preview on this frame.
    const here = observe(bx);
    if (!here || by - here.by < 6 || readGarbagePressure()) return true; // Skip an uncertain or low approach.
    const bits = toBits(board), shape = PIECE[piece][rot];
    // Prefer a slight overshoot. Avoid walls, overhangs and deep wells.
    const direction = Math.sign(bx - SPAWN_X) || (timingOffset(1) < 0 ? -1 : 1);
    const step = [direction, -direction].find(dx => {
      let y = here.by;
      while (fitsP(bits, shape, bx + dx, y)) y++;
      return y - here.by >= 6 && Math.abs(y - 1 - by) <= 3;
    });
    if (!step) return true;
    nextCorrection = state.placed + Math.round((1 + timingOffset(30) / 100) / Math.max(0.08, skill(bot).thinkRate));
    const start = performance.now();
    lastAirInput = { piece, step:[null, rot, bx + step, here.by], q, used:move.qUsed };
    await tap(step < 0 ? 'left' : 'right', spread);
    if (!live()) return false;
    await sleep(115 + timingOffset(25));
    const there = refresh() && observe(bx + step);
    if (!there || by - there.by < 4) return false;
    const reversal = performance.now();
    lastAirInput = { piece, step:[null, rot, bx, there.by], q, used:move.qUsed };
    await tap(step < 0 ? 'right' : 'left', spread);
    if (!live()) return false;
    await sleep(40 + timingOffset(8));
    if (!refresh() || !observe(bx)) return false;
    state.dropCounts.reconsidered++;
    trace('correction', { piece, from:bx + step, to:bx, pause:Math.round(reversal - start) });
    return true;
  }

  const isTurn = key => key === 'cw' || key === 'ccw' || key === 'flip';

  async function perform(move, q, naturalLock, pressure, turnStart, bot, board) {
    // Each input takes at least the level's step time, but gravity sets a
    // limit: all moves must finish before the piece can fall onto the stack
    // (half the rows to its landing, at the measured fall speed).
    const start = performance.now(), air = move.path.findIndex(([key]) => key === 'soft');
    const nAir = air < 0 ? move.path.length : air, firstY = move.path.length ? move.path[0][3] : move.by;
    const level = skill(bot);
    // Read the live slider, including changes after the lock choice was rolled.
    const forceDrop = () => CFG.rates.hardDrop === 100;
    const gravityLimit = state.msPerRow * Math.max(1, (move.by - firstY) / 2) / Math.max(1, nAir);
    // Pair inputs in shorter bursts while the settled stack is at least 15 rows high.
    // Keep the existing random draws and gravity limit, and reset each turn.
    const nearTop = board.slice(0, H - 15 + 1).some(row => row.some(Boolean));
    let beat = 0;
    const stepMs = () => {
      const pace = nearTop ? (beat++ % 2 ? 0.80 : 0.95) : 1;
      return Math.min(level.stepMs * (0.95 + Math.random() * 0.10) * pace, gravityLimit);
    };
    const turnMs = level.moveMs * (0.96 + Math.random() * 0.08) * (nearTop ? 0.88 : 1);
    // No extra waits on Instant, during a gravity replan or when gravity limits the step.
    const spread = state.hurry || gravityLimit < level.stepMs ? 0 : Math.min(4, Math.floor(level.stepMs / 8));
    const correctionDue = bot < 100 && state.placed >= nextCorrection && !pressure && !state.hurry && !state.blind &&
      !move.spin && !move.lines && air < 0 && state.msPerRow >= 100 &&
      !board.slice(0, H - CFG.w.tallFrom + 1).some(row => row.some(Boolean));

    // Only spend extra time in open air. Rotation spacing and one possible
    // thinking beat share a budget, separate from corrections and T-spins.
    const startY = move.useHold ? SPAWN_Y : state.curPos?.by ?? move.path[0]?.[3] ?? SPAWN_Y;
    const relaxed = bot < 100 && !pressure && !state.hurry && !state.blind && !naturalLock &&
      !correctionDue && !move.spin && air < 0 && move.by - startY >= 6 && state.msPerRow >= 100 &&
      !board.slice(0, H - CFG.w.dangerFrom + 1).some(row => row.some(Boolean));
    let budget = relaxed ? 160 : 0;
    const reassess = relaxed && state.lastMove?.lines >= 2 && timingOffset(4) < 0;
    const weigh = relaxed && !reassess && !move.lines && (move.closeCall || move.alternate) && timingOffset(1) === 0;
    lastAirInput = null;
    if (move.useHold) await tap('hold', spread);
    // Space the airborne inputs over the turn. Finish a tuck promptly once
    // Down has put the piece on the stack and the game's lock timer is running.
    const softIndex = move.path.findIndex(([key]) => key === 'soft');
    const airSteps = softIndex < 0 ? move.path.length : softIndex;
    const lastTurn = air < 0 ? -1 : move.path.findLastIndex(([key]) => isTurn(key));
    const showTurn = air >= 0 && lastTurn > air && bot < 100 && !pressure && !nearTop &&
      !state.hurry && !state.blind && state.msPerRow >= 100;
    const samePiece = () => state.on && state.cur && window.__tbotId === myId && bot === CFG.botPercent &&
      grabFrame() && geo && shiftedBy(q, readQueue(), move.qUsed);
    let lastInput = performance.now(), spinDeadline = 0;
    for (let i = 0; i <= move.path.length; i++) {
      if (bot < 100 && i <= airSteps && !state.hurry) {
        // Auto keeps the short gap at low Humanness. A manual 100% skips
        // even that gap once aligned, without skipping the preview check.
        const promptDrop = i === airSteps && (forceDrop() || (level.human <= 10 && !naturalLock));
        const nextInput = lastInput + stepMs();
        let deadline = i < airSteps || promptDrop ? nextInput : Math.max(turnStart + turnMs, nextInput);
        if (budget > 0) {
          // Existing waits count toward the gap, even when the next key drops the piece.
          const spacing = isTurn(move.path[i - 1]?.[0]) ? 105 + timingOffset(12)
            : isTurn(move.path[i]?.[0]) ? 70 + timingOffset(10) : 0;
          const reason = promptDrop ? null : reassess && i === 0 ? 'afterClear' : weigh && i === airSteps ? 'closeCall' : null;
          const beat = reason ? 110 + timingOffset(25) : 0;
          const extra = Math.min(budget, Math.max(beat, lastInput + spacing - deadline));
          deadline += extra;
          budget -= extra;
          if (reason) trace('think', { reason, ms:Math.round(extra), piece:move.piece });
        }
        while (performance.now() < deadline && state.cur && state.on && window.__tbotId === myId && bot === CFG.botPercent) {
          if (i === airSteps && forceDrop()) break;
          await sleep(Math.min(40, deadline - performance.now()));
        }
        // Gravity can lock a piece during a pause. Re-read before sending
        // the next input, including the extra preview shift from an empty hold.
        if (!state.cur || bot !== CFG.botPercent || !grabFrame()) return false;
        let preview = readQueue();
        // A straight drop after an empty Hold can beat the first rendered preview.
        if (forceDrop() && i === 0 && move.qUsed && !shiftedBy(q, preview, move.qUsed)) {
          await sleep(24);
          if (!state.on || window.__tbotId !== myId || bot !== CFG.botPercent || !grabFrame()) return false;
          preview = readQueue();
        }
        if (!shiftedBy(q, preview, move.qUsed)) return false;
        // Gravity pulled the piece below where the inputs expect it: like a
        // player, stop pausing and replan from where it really is, before it
        // locks short of its column.
        const seen = i > 0 && i < airSteps && detectActive(move.piece, move.path[i - 1]), pose = seen && poseOf(seen.p, seen.cells);
        if (pose && pose.by > move.path[i - 1][3]) {
          // learn the fall speed (ms per row), so later pieces move in time
          const rate = (performance.now() - start) / (pose.by - move.path[i - 1][3]);
          state.msPerRow = state.msPerRow === Infinity ? rate : Math.min(state.msPerRow, 0.7 * state.msPerRow + 0.3 * rate);
          state.hurry = true;
          trace('gravity', { want: move.path[i - 1].slice(1), pose });
          // This frame already verifies the piece and preview. A fresh
          // unrestricted search can select a settled shape near spawn.
          syncFromFrame(seen, preview);
          return 'replan';
        }
      }
      if (!state.on || window.__tbotId !== myId || bot !== CFG.botPercent) return false;
      if (i === move.path.length) break;
      const [name, rot, bx, by] = move.path[i];
      // First Down starts both limits. Keep the original T-spin timing when
      // rushed, and share its 120 ms pre-turn budget across repeated kicks.
      if (i === air && bot < 100 && !state.hurry && (showTurn || move.spin)) {
        spinDeadline = performance.now() + 120;
      }
      if (spinDeadline && isTurn(name)) {
        const beat = i !== air + 1 ? 40 + timingOffset(8)
          : (showTurn && i === lastTurn ? 96 : 72) + timingOffset(12);
        const wait = Math.min(beat, spinDeadline - performance.now());
        if (wait > 0) await sleep(wait);
        if (!samePiece()) return false;
        trace('spinBeat', { key:name, ms:Math.max(0, Math.round(wait)), piece:move.piece, spin:move.spin, lines:move.lines });
      }
      if (name !== 'soft') {
        if (i < airSteps) lastAirInput = { piece:move.piece, step:move.path[i], q, used:move.qUsed };
        await tap(name, i < airSteps ? spread : 0);
        lastInput = performance.now();
      } else if (!(await softDrop(move.piece, rot, bx, by, q, move.qUsed))) {
        return false;  // Re-read the pose before committing to a landing.
      }
      if (showTurn && i === lastTurn && !forceDrop() && lastInput < spinDeadline + 45) {
        // A key event can precede the rendered turn by several frames. Only
        // linger once the new pose is visible, with at most 230 ms from Down.
        const end = spinDeadline + 110, checkUntil = Math.min(end, lastInput + 40);
        for (;;) {
          if (!samePiece()) return false;
          if (showsPiece(move.piece, rot, bx, by)) {
            const visible = performance.now();
            const wait = Math.min(100 + timingOffset(12), end - visible);
            if (wait > 0) await sleep(wait);
            trace('turnShown', { piece:move.piece, rot, bx, by, ms:Math.round(performance.now()-visible) });
            break;
          }
          if (performance.now() >= checkUntil) break;
          await sleep(8);
        }
        if (!samePiece()) return false;
      }
    }
    if (!state.on || window.__tbotId !== myId) return false;
    if (forceDrop() || (!naturalLock && CFG.rates.hardDrop !== 0)) {
      if (forceDrop() && air >= 0 && (!grabFrame() || !geo || !shiftedBy(q, readQueue(), move.qUsed))) return false;
      // At low Humanness the old per-turn roll rarely survived the safety checks.
      // Wait for a safe turn after each cooldown, without changing the planned move.
      if (correctionDue && !forceDrop() && !(await reconsider(move, board, q, bot, spread))) return false;
      await tap('drop');
      return 'hard';
    }
    // Release Down at the landing pose and let the game's lock delay finish.
    // A line clear can advance the preview before we see the landed piece.
    const key = CFG.keys.soft;
    let since = performance.now();
    fire('keydown', key);
    try {
      const deadline = since + CFG.softWaitMs;
      do {
        await sleep(12, since);
        since = performance.now();
        if (!state.on || window.__tbotId !== myId) return false;
        if (forceDrop()) break;
        if (grabFrame() && geo && (showsPiece(move.piece, move.rot, move.bx, move.by) ||
            shiftedBy(q, readQueue(), 1 + move.qUsed))) break;
      } while (performance.now() < deadline);
    } finally {
      fire('keyup', key);
    }
    // If the slider changed during Down, release it first. Never send
    // Space to a newly spawned piece or an unreadable board.
    if (forceDrop() && state.on && bot === CFG.botPercent && window.__tbotId === myId &&
        grabFrame() && geo && shiftedBy(q, readQueue(), move.qUsed)) {
      await tap('drop');
      return 'hard';
    }
    return 'soft';
  }

  // ---------------------------------------------------------------------------
  // Main loop
  // ---------------------------------------------------------------------------
  const state = { on: false, running: false, recovering: false, noQueue: 0, placed: 0, lines: 0, tetrises: 0, burns: 0, resyncs: 0, syncFails: 0, mismatches: 0, garbageRows: 0, blind: 0, syncMiss: 0, hurry: false, slowSoft: 0, msPerRow: Infinity, chain: { b2b: -1, combo: -1 },
    everWorked: false, cur: null, curPos: null, syncBoard: null, q: null, expected: null, lastMove: null, log: [], trace: [], msg: 'off' };

  // running averages (ms) of each phase of a turn: read, search, keys, wait for the queue
  const P = state.perf = { n: 0, read: 0, search: 0, keys: 0, wait: 0, turn: 0 };
  const planner = createPlanner();
  state.dropCounts = { soft: 0, hard: 0, alternate: 0, reconsidered: 0 };
  function perf(a, b, c, d, e) {
    const k = Math.min(++P.n, 50), f = (o, v) => P[o] += (v - P[o]) / k;
    f('read', b - a); f('search', c - b); f('keys', d - c); f('wait', e - d); f('turn', e - a);
  }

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
      if (!state.on || window.__tbotId !== myId) return null;
      let nq = null;
      if (grabFrame() && geo) nq = readQueue();
      if (shiftedBy(q, nq, k)) return nq;
      const now = performance.now(), dt = now - last; last = now;
      if (nq) visibleMs += dt; else hiddenMs += dt;
      if (visibleMs > timeoutMs || hiddenMs > 350) return null;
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
      if (key(sh.map(([x, y]) => [by + y, bx + x])) === target) return { rot, bx, by };
    }
    return null;
  }

  function syncFromFrame(act, q) {
    const hs = readHoldState();
    state.cur = act.p; state.q = q; state.hold = holdFromState(hs);
    state.curPos = poseOf(act.p, act.cells);
    state.syncBoard = readBoard(act);
    if (state.syncBoard && !plausible(state.syncBoard)) state.syncBoard = null;
    state.expected = null;
    state.syncMiss = 0;
    trace('sync', { p: act.p, pos: state.curPos, hold: hs });
  }

  function beginRecovery(reason, lateMs) {
    if (!state.recovering) state.resyncs++;
    trace('recover', { reason, lateMs });
    resetTracking();
    Object.assign(state, { recovering:true, cur:null, curPos:null, q:null, hold:undefined,
      expected:null, syncBoard:null, blind:0, syncMiss:0, hurry:false, readFail:null, badRead:null });
    status('recovering · reading board');
  }

  function recoverySample() {
    if (!grabFrame() || !(geo = calibrate())) return null;
    const q = readQueue();
    if (!q) return null;
    const hint = lastAirInput;
    let act = detectActive();
    if (!act && hint && hint.q.slice(hint.used).every((p, i) => p === q[i])) {
      act = detectActive(hint.piece, hint.step);
    }
    if (!act) return null;
    const pose = poseOf(act.p, act.cells), board = readBoard(act);
    if (!pose || !board || !plausible(board)) return null;
    return { q, act, pose, board, hold:readHoldState() };
  }

  // Ignore the old model entirely. Only gravity may move the piece between
  // observations. A lock, hold, clear or garbage rise restarts confirmation.
  async function recoverBoard() {
    const a = recoverySample();
    if (!a) return false;
    await sleep(32);
    if (!state.on || !state.recovering || window.__tbotId !== myId) return false;
    const b = recoverySample();
    if (!b || a.act.p !== b.act.p || a.hold !== b.hold || a.pose.rot !== b.pose.rot ||
        a.pose.bx !== b.pose.bx || b.pose.by < a.pose.by || a.q.join('') !== b.q.join('') ||
        a.board.floorStart !== b.board.floorStart || countDiff(a.board, b.board)) return false;
    syncFromFrame(b.act, b.q);
    state.expected = b.board;  // Both recovery frames already confirmed the stack.
    state.recovering = false;
    lastAirInput = null;
    state.hurry = true;
    trace('recovered', { p:b.act.p, pos:b.pose, queue:b.q.join(''), hold:b.hold });
    status('board recovered');
    return true;
  }

  // Work out which piece is falling by looking at the screen. Never presses a
  // key blindly: a blind hold/drop is what used to wreck the stack.
  async function sync(hint) {
    const t0 = performance.now();
    while (state.on && window.__tbotId === myId && performance.now() - t0 < 450) {
      if (grabFrame()) {
        const g = calibrate();
        if (g) {
          geo = g;
          const q = readQueue();
          // A garbage rise moves settled shapes into the spawn area. The
          // last verified piece is still falling if its preview hasn't moved.
          const samePreview = hint && q && q.every((piece, i) => piece === hint.queue[i]);
          const act = q && detectActive(samePreview ? hint.piece : null);
          if (act) {
            syncFromFrame(act, q);
            return true;
          }
        }
      }
      await sleep(15);
    }
    trace('syncfail');
    if (state.on && window.__tbotId === myId) beginRecovery('piece lost');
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
        try {
          await playUntilInterrupted();
        } catch (e) {
          if (!(e instanceof FrameStall)) throw e;
          beginRecovery('timer stall', e.late);
        }
      }
    } catch (e) {
      console.error('[bot]', e); status('error: ' + e.message); state.on = false;
    } finally {
      state.running = false;
      if (!state.on && state.syncFails < 3) status('off');
    }
  }

  async function playUntilInterrupted() {
    let resyncHint = null;
    while (state.on && window.__tbotId === myId) {
      // Pace before reading the next board, so the read and search use fresh
      // state after the wait. Small slices let F8 stop a slow cap promptly.
      while (state.on && CFG.maxPps > 0 && state.lastPlacedAt &&
             performance.now() - state.lastPlacedAt < 1000 / CFG.maxPps) {
        await sleep(Math.min(50, 1000 / CFG.maxPps - (performance.now() - state.lastPlacedAt)));
      }
      if (!state.on || window.__tbotId !== myId) break;
      if (handleRestartMenu()) { resyncHint = null; await sleep(250); continue; }
      if (state.recovering) {
        resyncHint = null;
        if (!await recoverBoard()) {
          if (!state.on || window.__tbotId !== myId) break;
          resetTracking();
          await sleep(65);
          continue;
        }
      }
      if (!grabFrame()) { status('no canvas'); await sleep(300); continue; }
      if (!geo) {
        geo = calibrate();
        if (!geo) {
          if (++state.noQueue >= 3) resetTracking();
          status('no board found'); await sleep(300); continue;
        }
      }
      if (!state.cur) {
        if (!readQueue()) {
          status('no queue (not in game?)'); geo = null;
          // tracking may have locked onto the wrong thing (e.g. during a top-out
          // animation): forget it and search the whole screen again
          if (++state.noQueue >= 3) resetTracking();
          await sleep(300); continue;
        }
        state.noQueue = 0;
        if (await sync(resyncHint)) resyncHint = null;
        else if (!state.recovering) { status('waiting for a piece'); await sleep(100); }
        continue;
      }

      // Never stall here: gravity keeps running. Read the frame in which the new
      // piece just spawned (it's still above the board), then play from the model.
      let board;
      const tA = performance.now();
      const seen = readNow();
      if (!state.expected) {
        // first read after a sync: the falling piece may already be inside the board
        // This usually follows a line clear, whose particles can paint
        // short-lived blocks. Keep only a board that holds still.
        board = null;
        // readNow() leaves out the falling piece the same way on every read.
        for (let i = 0; i < 12 && !board; i++) {
          if (i) {
            await sleep(25);
            if (!state.on || window.__tbotId !== myId) break;
            if (restartButton()) break;
            if (!grabFrame()) continue;
          }
          const b = readNow();
          if (b) board = await confirmedRead(b);
        }
        if (!state.on || window.__tbotId !== myId) break;
        if (!board) {
          state.cur = null;
          if (handleRestartMenu()) continue;
          trace('busy', { why: state.readFail, bad: state.badRead });
          beginRecovery('unstable read');
          continue;
        }
      } else {
        board = state.expected;
        if (!seen) {
          beginRecovery('lost board');
          continue;
        }
        if (countDiff(seen, board)) {
          // a real disagreement (misdrop, eaten key) is stable; a phantom is not
          const diff = countDiff(seen, board);
          const sure = await confirmedRead(seen);
          if (sure) {
            const rising = garbageRise(board, seen);
            if (rising) state.garbageRows += rising; else state.mismatches++;
            const f = b => b.map(r => r.map(v => v ? '#' : '.').join(''));
            state.log.push({ n: state.placed, diff, rising, last: state.lastMove, read: f(seen), exp: f(board) });
            if (state.log.length > 20) state.log.shift();
            trace(rising ? 'garbage' : 'adopt', { diff, rows: rising });
            board = seen;
          } else {
            // The board may be moving because an attack arrived. Do not
            // execute a move planned against the old stack in that case.
            resyncHint = { piece: state.cur, queue: state.q };
            state.resyncs++; state.cur = null; state.expected = null;
            trace('unstableBoard', { diff });
            continue;
          }
        }
      }
      if (readQueue()?.join('') !== state.q.join('')) {
        beginRecovery('preview changed');
        continue;
      }
      if (frame && geo) {
        // The queue determines the active piece. A disconnected four-cell
        // group in a high stack can otherwise be mistaken for a new piece.
        const act = detectActive(state.cur);
        // A speed cap or a confirmation read gives gravity time to move the
        // piece. Plan from its observed position, not the spawn position.
        if (act && act.p === state.cur) state.curPos = poseOf(act.p, act.cells);
      }
      if (state.hold === undefined) { const h = holdFromState(readHoldState()); if (h !== undefined) state.hold = h; }  // learn hold after sync
      const holdKnown = state.hold !== undefined;
      const q = state.q;
      const tB = performance.now();
      const pressure = readGarbagePressure();
      const bot = CFG.botPercent;
      const move = planner.choose(board, state.cur, holdKnown ? state.hold : null, q, holdKnown, state.curPos, bot, pressure, state.chain);
      const tC = performance.now();
      // An unusually slow search can outlive the pose it planned against.
      if (tC - tB >= stallMs && !state.hurry) {
        beginRecovery('slow search', Math.round(tC - tB));
        continue;
      }
      if (!move) { status('no move'); state.cur = null; await sleep(300); continue; }

      if (!state.on || window.__tbotId !== myId) break;
      // Second guesses and slow locks come with the skill level.
      const level = skill(bot);
      const natural = useNaturalLock(level.hardShare);
      const drop = await perform(move, q, natural, pressure, state.lastPlacedAt || tA, bot, board);
      if (drop === 'replan') continue;
      if (!drop) {
        if (state.on && window.__tbotId === myId) beginRecovery('interrupted move');
        continue;
      }
      const tD = performance.now();
      state.curPos = null;

      // queue advances by 1 per placed piece, +1 if hold pulled from the queue
      const k = 1 + move.qUsed;
      const nq = await waitShift(q, k);
      if (!nq) {
        if (!state.on || window.__tbotId !== myId) break;
        trace('noshift', { q: q.join(''), k, read: readQueue() && readQueue().join('') });
        if (!state.everWorked && ++state.syncFails >= 3) {
          // never once got a reaction: almost always custom controls
          state.on = false;
          status('the game is not reacting to the bot\'s keys. Press F9 to set your TETR.IO controls');
          break;
        }
        beginRecovery('missing preview shift');
        continue;
      }
      lastAirInput = null;
      state.lastPlacedAt = performance.now(); state.hurry = false;
      planner.locked(bot, move.holeGain);
      state.dropCounts[drop]++;
      const sent = attackFor(move.lines, move.spin, move.lines > 0 && move.board.every(row => row.every(v => !v)), state.chain.b2b, state.chain.combo);
      state.chain = { b2b: sent[1], combo: sent[2] };
      state.placed++; state.lines += move.lines; if (move.lines === 4) state.tetrises++; else if (move.lines) state.burns++;
      state.expected = move.board;
      if (move.useHold) state.hold = move.holdAfter;
      state.lastMove = { piece: move.piece, rot: move.rot, bx: move.bx, hold: move.useHold, lines: move.lines, drop };
      state.syncFails = 0; state.everWorked = true;
      perf(tA, tB, tC, tD, performance.now());
      state.cur = q[k - 1];
      state.q = nq;
      status(`${state.placed} pcs · ${state.tetrises} quads · ${state.burns} non-quad clears · ${state.resyncs} resyncs${pressure ? ' · incoming garbage' : ''}${CFG.tucks ? '' : ' · tucks OFF: set SDF to max'}`);
    }
  }

  // A piece touching the stack can lose both its ghost and its floating
  // outline before lock. During the confirmation reads after sync, gravity
  // is the only input. Recover only an exact downward translation that
  // accounts for every change to the observed stack.
  function restingPose(board, queue) {
    const before = state.syncBoard, start = state.curPos;
    if (state.expected || !before || !start || !state.cur || !state.q ||
        !queue.every((p, i) => p === state.q[i]) || before.floorStart !== board.floorStart) return null;
    const cells = [];
    for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
      if (board[r][c] === before[r][c]) continue;
      if (!board[r][c] || cells.length === 4) return null;
      cells.push([r, c]);
    }
    if (cells.length !== 4) return null;
    const pose = poseOf(state.cur, cells);
    if (!pose || pose.rot !== start.rot || pose.bx !== start.bx || pose.by < start.by ||
        !showsPiece(state.cur, pose.rot, pose.bx, pose.by)) return null;
    return pose;
  }

  // Board from the current frame, or null if the frame is unusable
  // (no board found, flash/level-up screen, or a mid-bounce offset read).
  function readNow() {
    if (!frame) return null;
    state.readFail = null; state.badRead = null;
    const g = calibrate();   // the board shakes/bounces after drops and clears
    if (!g) { state.readFail = 'frame'; return null; }
    geo = g;
    const queue = readQueue();
    if (!queue) { state.readFail = 'queue'; return null; }
    const act = detectActive(state.cur);
    const b = readBoard(act);
    if (!b) { state.readFail = 'row'; return null; }
    if (!act) {
      const pose = restingPose(b, queue);
      if (pose) {
        state.curPos = pose;
        return state.syncBoard;
      }
    }
    if (!plausible(b)) { state.readFail = 'implausible'; state.badRead = { why: 'implausible', rows: b.map(r => r.join('')), act: act && act.cells, geo: { ...geo } }; return null; }
    return b;
  }

  // Line clears only ever leave empty rows at the top, so an empty row under a
  // non-empty one means we read a moving/offset board.
  // A full row above the verified solid floor is a transient line clear.
  function plausible(b) {
    let seen = false;
    for (let r = 0; r < H; r++) {
      if (r < (b.floorStart ?? H) && b[r].every(v => v)) return false;
      const any = b[r].some(v => v);
      if (any) seen = true; else if (seen) return false;
    }
    return true;
  }

  function countDiff(a, b) {
    let d = 0;
    for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) if (a[r][c] !== b[r][c]) d++;
    return d;
  }

  // Recognize an exact upward shift followed by near-full rows. This is only
  // diagnostic; the confirmed screen board remains the source of truth.
  function garbageRise(before, after) {
    for (let n = 1; n <= 8; n++) {
      if (!after.slice(H - n).every(row => row.filter(Boolean).length >= 8)) continue;
      let same = true;
      for (let r = 2; r < H - n && same; r++)
        for (let c = 0; c < W; c++) if (after[r][c] !== before[r + n][c]) { same = false; break; }
      if (same) return n;
    }
    return 0;
  }

  // The versus display places a meter immediately left of the board. In
  // Zen backfire testing, imminent rows are red. Ignore other colors and any
  // unframed background instead of guessing at the amount or attack timing.
  function readGarbagePressure() {
    if (!frame || !geo) return 0;
    const { x0, y0, cell: C } = geo;
    let edge = 0, red = 0;
    for (let r = 0; r < H; r++) {
      const y = y0 + (r + 0.5) * C;
      if (geo.wideMeter ? isAmber(x0 - 1.1 * C, y) : isWhite(x0 - 0.8 * C, y)) edge++;
      const [R, G, B] = px(x0 - 0.4 * C, y);
      if (R > 120 && R > 2 * G && R > 2 * B) red++;
    }
    return edge >= 12 ? red : 0;
  }

  // ---------------------------------------------------------------------------
  // UI
  // ---------------------------------------------------------------------------
  let badge = null, toggleButton, speedSlider, speedValue, styleSlider, styleValue;
  let autoQuickPlay = false, autoLeague = false, restartDelay = 'random';
  let pendingButton = null, pendingLabel = '', clickAfter = 0;
  const AUTO_STORE = 'tbot.quickPlay.auto', LEAGUE_STORE = 'tbot.league.auto', DELAY_STORE = 'tbot.quickPlay.delay';
  const delays = [5, 10, 30];
  try {
    autoQuickPlay = localStorage.getItem(AUTO_STORE) === 'true';
    autoLeague = localStorage.getItem(LEAGUE_STORE) === 'true';
    const saved = localStorage.getItem(DELAY_STORE);
    if (delays.includes(Number(saved))) restartDelay = Number(saved);
  } catch { /* storage unavailable */ }

  function canClick(button) {
    if (!button || button.disabled || button.getAttribute('aria-disabled') === 'true' ||
        !button.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    const box = button.getBoundingClientRect();
    return box.width > 0 && box.height > 0 &&
      button.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
  }

  function restartButton() {
    if (!autoLeague && !autoQuickPlay) return null;
    const header = document.getElementById('header_text')?.textContent.trim();
    if (autoQuickPlay && header === 'QUICK PLAY') {
      const button = document.querySelector('#zenithmenu #start_zenith');
      const label = button?.querySelector('#start_zenith_label')?.textContent.trim().toUpperCase();
      if ((label === 'START' || label === 'AGAIN') && canClick(button)) return { button, label, mode: 'Quick Play' };
    }
    if (autoLeague) {
      const next = document.querySelector('#endleagueview #backtoleague');
      if (next?.textContent.trim() === 'NEXT' && canClick(next)) return { button: next, label: 'NEXT', mode: '1v1' };
      if (header === 'TETRA LEAGUE') {
        const results = document.querySelector('#victoryview #backtoroom');
        if (results?.textContent.trim() === 'NEXT' && canClick(results)) return { button: results, label: 'NEXT', mode: '1v1' };
        const button = document.querySelector('#leagueview #enter_matchmaking');
        if (button?.querySelector('h1')?.textContent.trim() === 'ENTER MATCHMAKING' && canClick(button))
          return { button, label: 'ENTER MATCHMAKING', mode: '1v1' };
      }
    }
    return null;
  }

  const restartBoxes = new Map();
  function setAutoRestart(key, enabled) {
    if (key === LEAGUE_STORE) autoLeague = enabled;
    else autoQuickPlay = enabled;
    const box = restartBoxes.get(key);
    if (box) box.checked = enabled;
    pendingButton = null;
    try { localStorage.setItem(key, String(enabled)); } catch { /* session only */ }
  }

  function stopAutoRestart() {
    if (autoLeague) setAutoRestart(LEAGUE_STORE, false);
    if (autoQuickPlay) setAutoRestart(AUTO_STORE, false);
  }

  function restartDelayMs() {
    return 1000 * (restartDelay === 'random' ? 1 + Math.floor(Math.random() * 60) : restartDelay);
  }

  function handleRestartMenu() {
    const action = restartButton();
    if (!action) { pendingButton = null; return false; }
    const now = performance.now();
    if (pendingButton !== action.button || pendingLabel !== action.label) {
      pendingButton = action.button;
      pendingLabel = action.label;
      clickAfter = now + (action.label === 'NEXT' ? 0 : restartDelayMs());
    }
    if (now >= clickAfter) {
      resetTracking();
      Object.assign(state, { cur:null, curPos:null, syncBoard:null, expected:null, q:null, hold:null,
        recovering:false, blind:0, syncMiss:0, syncFails:0, hurry:false, lastPlacedAt:0, msPerRow:Infinity,
        chain:{ b2b:-1, combo:-1 } });
      trace(action.mode === '1v1' ? 'leagueClick' : 'quickPlayClick', { action: action.label });
      clickAfter = action.mode === '1v1' ? Infinity : now + restartDelayMs();
      action.button.click();
      status(action.label === 'NEXT' ? '1v1 results' : 'starting ' + action.mode);
    } else if (Number.isFinite(clickAfter)) {
      status(action.mode + ' · ' + Math.ceil((clickAfter - now) / 1000) + 's');
    }
    return true;
  }
  const unlimitedPosition = 20.25;
  function showSpeed() {
    const label = CFG.maxPps ? CFG.maxPps + ' PPS' : 'Unlimited';
    speedSlider.value = String(CFG.maxPps || unlimitedPosition);
    speedSlider.setAttribute('aria-valuetext', label);
    speedValue.textContent = label;
  }
  function addRateControls(settings) {
    for (const [key, name, hint] of [
      ['hardDrop', 'Hard drop', 'At 100%, hard drop as soon as the piece is lined up, at any Humanness.'],
      ['tSpin', 'T-spin', 'Chance to take an available line-clearing T-spin, including Hold.'],
      ['mistake', 'Mistake', 'Chance to leave one extra hole on a low stack without incoming garbage.']
    ]) {
      const row = document.createElement('div');
      row.style.cssText = 'display:grid;grid-template-columns:68px minmax(60px,1fr) 36px 44px;align-items:center;gap:5px;margin:6px 0';
      row.title = hint;
      const slider = document.createElement('input');
      slider.type = 'range';
      slider.min = '0';
      slider.max = '100';
      slider.setAttribute('aria-label', name);
      slider.setAttribute('aria-description', hint);
      slider.style.cssText = 'width:100%;margin:0;accent-color:#65da99;cursor:pointer;touch-action:none';
      const value = document.createElement('output');
      value.style.cssText = 'text-align:right;font-variant-numeric:tabular-nums';
      const auto = document.createElement('button');
      auto.type = 'button';
      auto.textContent = 'Auto';
      auto.setAttribute('aria-label', 'Reset ' + name + ' to Auto');
      auto.style.cssText = 'border:1px solid #59636c;border-radius:4px;padding:2px 0;font:inherit;cursor:pointer';
      function render() {
        const n = CFG.rates[key];
        slider.value = String(n ?? 50);
        slider.style.opacity = n === null ? '0.55' : '1';
        slider.setAttribute('aria-valuetext', n === null ? 'Auto' : n + '%');
        value.textContent = n === null ? '—' : n + '%';
        auto.disabled = n === null;
        auto.style.background = n === null ? '#65da99' : 'transparent';
        auto.style.color = n === null ? '#101615' : 'white';
      }
      function set(n) {
        CFG.rates[key] = n;
        try { localStorage.setItem(RATE_STORE, JSON.stringify(CFG.rates)); } catch { /* session only */ }
        render();
      }
      slider.addEventListener('input', () => set(slider.valueAsNumber));
      // Clicking the resting thumb at 50% must also switch out of Auto.
      slider.addEventListener('click', () => { if (CFG.rates[key] === null) set(slider.valueAsNumber); });
      auto.addEventListener('click', () => set(null));
      row.append(name, slider, value, auto);
      settings.append(row);
      render();
    }
  }

  function showHumanness() {
    const bot = CFG.botPercent;
    styleSlider.value = String(100 - bot);
    styleValue.textContent = strategyLabel(bot) + ' · ' + paceLabel(bot);
    styleSlider.setAttribute('aria-valuetext', styleValue.textContent);
    const human = 100 - bot;
    styleValue.textContent += ' · Fucks given: ' + Math.max(0, Math.ceil((human - 15) / 30));
  }
  let controlsObserver;
  function mountControls() {
    if (!badge || window.__tbotId !== myId || !document.body) return;
    const full = document.fullscreenElement;
    // Replaced elements such as a fullscreen canvas cannot render children.
    // In that case keep the same fixed controls above it in the browser's top layer.
    const useTopLayer = full && full.matches('canvas, video, img, iframe') && 'showPopover' in badge;
    const parent = full || document.body;
    if (badge.parentNode !== parent) {
      parent.appendChild(badge);
      controlsObserver.disconnect();
      controlsObserver.observe(parent, { childList: true });
      controlsObserver.observe(document.documentElement, { childList: true });
    }
    if (useTopLayer) {
      badge.popover = 'manual';
      if (!badge.matches(':popover-open')) badge.showPopover();
    } else if (badge.hasAttribute('popover')) {
      badge.removeAttribute('popover');
    }
  }
  function status(msg) {
    if (window.__tbotId !== myId) return;
    state.msg = msg;
    if (!badge && document.body) {
      badge = document.createElement('div');
      badge.id = 'tbot-controls';
      badge.style.cssText = 'all:initial;display:block;position:fixed;inset:auto auto 8px 8px;margin:0;padding:0;border:0;width:max-content;max-width:calc(100vw - 16px);background:transparent;z-index:2147483647;pointer-events:auto';
      const panel = document.createElement('div');
      panel.style.cssText = 'box-sizing:border-box;max-height:calc(100vh - 16px);overflow:auto;padding:8px 12px;font:13px/1.4 system-ui,sans-serif;color:white;background:#171a1ef5;border:1px solid #555;border-radius:6px;user-select:none;color-scheme:dark';
      badge.attachShadow({ mode: 'open' }).appendChild(panel);
      toggleButton = document.createElement('button');
      toggleButton.type = 'button';
      toggleButton.style.cssText = 'display:block;background:transparent;border:0;color:inherit;padding:0;font:inherit;cursor:pointer';
      toggleButton.title = 'F8 toggles play · F9 sets keys';
      toggleButton.addEventListener('click', () => { toggleButton.blur(); toggle(); });
      const label = document.createElement('label');
      label.style.cssText = 'display:flex;align-items:center;gap:8px;margin-top:4px';
      label.append('Speed');
      speedSlider = document.createElement('input');
      speedSlider.type = 'range';
      speedSlider.min = '0.25';
      speedSlider.max = String(unlimitedPosition);
      speedSlider.step = '0.25';
      speedSlider.setAttribute('aria-label', 'Bot speed');
      speedSlider.title = 'Pieces per second · far right for unlimited';
      speedSlider.style.cssText = 'width:140px;accent-color:#65da99;cursor:pointer';
      speedSlider.addEventListener('input', () => {
        const value = speedSlider.valueAsNumber;
        CFG.maxPps = value === unlimitedPosition ? 0 : value;
        try { localStorage.setItem(SPEED_STORE, String(CFG.maxPps)); } catch { /* storage blocked */ }
        showSpeed();
      });
      speedValue = document.createElement('output');
      label.append(speedSlider, speedValue);
      const styleLabel = document.createElement('label');
      styleLabel.style.cssText = label.style.cssText;
      styleSlider = document.createElement('input');
      styleSlider.type = 'range';
      styleSlider.min = '0';
      styleSlider.max = '100';
      styleSlider.setAttribute('aria-label', 'Humanness');
      styleSlider.style.cssText = 'width:clamp(90px,25vw,200px);height:26px;margin:0;accent-color:#65da99;cursor:pointer;touch-action:none';
      styleSlider.addEventListener('input', () => {
        CFG.botPercent = 100 - styleSlider.valueAsNumber;
        try { localStorage.setItem(STYLE_STORE, String(CFG.botPercent)); } catch { /* storage blocked */ }
        showHumanness();
      });
      const heading = document.createElement('strong');
      heading.textContent = 'Humanness';
      styleLabel.append('Instant', styleSlider, 'Human');
      styleValue = document.createElement('output');
      panel.append(heading, styleLabel, styleValue, label, toggleButton);
      const settings = document.createElement('details');
      settings.style.cssText = 'margin-top:6px;border-top:1px solid #484d54;padding-top:4px';
      const summary = document.createElement('summary');
      summary.textContent = 'Settings';
      summary.style.cursor = 'pointer';
      settings.append(summary);
      addRateControls(settings);
      for (const [key, title, enabled] of [[AUTO_STORE, 'Auto-restart Quick Play', autoQuickPlay],
          [LEAGUE_STORE, 'Auto-restart 1v1', autoLeague]]) {
        const autoLabel = document.createElement('label');
        autoLabel.style.cssText = label.style.cssText;
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.checked = enabled;
        restartBoxes.set(key, box);
        box.addEventListener('change', () => {
          setAutoRestart(key, box.checked);
          if (box.checked && !state.on && !setup && restartButton()) toggle();
        });
        autoLabel.append(box, title);
        settings.append(autoLabel);
      }
      const delayLabel = document.createElement('label');
      delayLabel.style.cssText = label.style.cssText;
      const delaySelect = document.createElement('select');
      delaySelect.add(new Option('Random · 1–60 seconds', 'random'));
      for (const seconds of delays) delaySelect.add(new Option(seconds + ' seconds', String(seconds)));
      delaySelect.value = String(restartDelay);
      delaySelect.addEventListener('change', () => {
        restartDelay = delaySelect.value === 'random' ? 'random' : Number(delaySelect.value);
        pendingButton = null;
        try { localStorage.setItem(DELAY_STORE, String(restartDelay)); } catch { /* session only */ }
      });
      delayLabel.append('Restart delay', delaySelect);
      settings.append(delayLabel);
      panel.append(settings);
      for (const type of ['pointerdown', 'mousedown', 'click']) badge.addEventListener(type, e => e.stopPropagation());
      document.getElementById(badge.id)?.remove();
      controlsObserver = new MutationObserver(() => {
        if (window.__tbotId !== myId) controlsObserver.disconnect();
        else if (!badge.isConnected) mountControls();
      });
      mountControls();
      showSpeed();
      showHumanness();
    }
    if (badge) {
      toggleButton.textContent = `BOT ${state.on ? 'ON' : 'OFF'} · ${msg}`;
      toggleButton.setAttribute('aria-pressed', String(state.on));
      toggleButton.style.color = state.on ? '#65da99' : 'inherit';
    }
  }

  function toggle() {
    if (setup) return;
    state.on = !state.on;
    state.recovering = false;
    lastAirInput = null;
    if (!state.on) stopAutoRestart();
    // Retry tucks on each start: SDF may have been raised since they were turned off.
    if (state.on) { resetTracking(); state.lastPlacedAt = 0; CFG.tucks = true; }
    state.cur = null; state.expected = null; state.syncFails = 0;
    status(state.on ? 'starting' : 'off');
    if (state.on) loop();
  }

  // ---------------------------------------------------------------------------
  // Key setup (F9): press your own TETR.IO key for each action. Saved in this
  // browser so it survives reloads.
  // ---------------------------------------------------------------------------
  const KEY_STORE = 'tbot.keys.v1';
  const SPEED_STORE = 'tbot.maxPps.v1';
  const STYLE_STORE = 'tbot.humanness.v1';
  const RATE_STORE = 'tbot.rates.v1';
  try {
    const saved = JSON.parse(localStorage.getItem(RATE_STORE));
    for (const key of Object.keys(CFG.rates)) {
      const n = saved?.[key];
      if (Number.isInteger(n) && n >= 0 && n <= 100) CFG.rates[key] = n;
    }
  } catch { /* Invalid or unavailable storage leaves each setting on Auto. */ }
  try {
    const value = Number(localStorage.getItem(STYLE_STORE));
    if (Number.isInteger(value) && value >= 0 && value <= 100) CFG.botPercent = value;
  } catch { /* storage blocked: use Human */ }
  try {
    const saved = localStorage.getItem(SPEED_STORE);
    if (saved !== null && Number.isFinite(Number(saved)) && Number(saved) >= 0 && Number(saved) <= 20) CFG.maxPps = Number(saved);
  } catch (e) { /* storage blocked: use unlimited */ }
  const SETUP_STEPS = [['left', 'MOVE LEFT'], ['right', 'MOVE RIGHT'], ['cw', 'ROTATE CLOCKWISE'],
    ['ccw', 'ROTATE COUNTER-CLOCKWISE'], ['flip', 'ROTATE 180'], ['hold', 'HOLD'], ['drop', 'HARD DROP'], ['soft', 'SOFT DROP']];
  try {
    const saved = JSON.parse(localStorage.getItem(KEY_STORE) || 'null');
    if (saved) for (const [name] of SETUP_STEPS) if (saved[name] && saved[name].code) CFG.keys[name] = saved[name];
  } catch (e) { /* storage blocked: use defaults */ }

  let setup = null;   // { step, keys }
  function startSetup() {
    stopAutoRestart();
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
  // Wake only on a visible menu for an enabled mode.
  // Detached screen readers and test harnesses have no browser timer.
  if (window.setInterval) {
    const timer = window.setInterval(() => {
      if (window.__tbotId !== myId) { window.clearInterval(timer); return; }
      if (!state.on && !state.running && !setup && restartButton()) toggle();
    }, 750);
  }
  window.addEventListener('keydown', e => {
    if (window.__tbotId !== myId || !e.isTrusted) return;
    if (setup) {   // swallow keys during setup so the game doesn't act on them
      e.preventDefault(); e.stopImmediatePropagation();
      if (!e.repeat) setupKey(e);
      return;
    }
    if (e.key === CFG.toggleKey) { e.preventDefault(); e.stopPropagation(); toggle(); }
    else if (e.key === 'F9') { e.preventDefault(); e.stopPropagation(); startSetup(); }
    else if (e.key === 'F10') {
      e.preventDefault(); e.stopImmediatePropagation();
      if (speedSlider && badge?.shadowRoot.activeElement === speedSlider) speedSlider.blur();
      else speedSlider?.focus();
    } else if (e.target === badge && badge.shadowRoot.activeElement?.type === 'range') {
      if (e.key === 'Escape') { e.preventDefault(); badge.shadowRoot.activeElement.blur(); }
      e.stopImmediatePropagation();
    }
  }, true);
  window.addEventListener('keyup', e => {
    if (setup && e.isTrusted && window.__tbotId === myId) { e.preventDefault(); e.stopImmediatePropagation(); }
    else if (e.isTrusted && window.__tbotId === myId && e.composedPath()[0]?.type === 'range' && e.target === badge) e.stopImmediatePropagation();
  }, true);
  document.addEventListener('fullscreenchange', mountControls);
  document.addEventListener('DOMContentLoaded', () => status('off'));

  // debug handle
  window.__tbot = { CFG, SHAPES, state, toggle, grabFrame, calibrate, readQueue, readHold, readHoldState, detectActive, readBoard, bestMove, evaluate, garbageRise, readGarbagePressure,
    get geo() { return geo; }, set geo(g) { geo = g; } };
  console.log('[bot] loaded — press ' + CFG.toggleKey + ' in game');
  if (document.body) status('off');
})();
