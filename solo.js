'use strict';
(() => {
  const { SHAPES, createPlanner, routes, KICK_LIST } = window.soloEngine;
  const ctx = document.querySelector('canvas').getContext('2d');
  const slider = document.querySelector('#style'), pace = document.querySelector('#pace');
  const mode = document.querySelector('#mode'), stats = document.querySelector('#stats');
  const timing = document.querySelector('#timing');
  const colors = { T:'#b58fe4', O:'#ebc665', L:'#ed9863', Z:'#ed818b', S:'#92d79e', J:'#839bea', I:'#71d3df' };
  const emptyRow = () => Array(10).fill(0);
  const spawn = () => ({ rot:0, bx:3, by:-2 });
  let board, piece, pose, hold, held, queue, bag, human, over, turn, planner;
  let pieces, lines, hardStreak, lastDrop, nextDoubt, groundedAt, nextGravity, manualStart, manualCount, manualMs;
  function next() {
    if (!bag.length) {
      bag = Object.keys(SHAPES);
      for (let i = bag.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [bag[i], bag[j]] = [bag[j], bag[i]];
      }
    }
    return bag.pop();
  }
  function pull() { queue.push(next()); return queue.shift(); }
  function fits(p) {
    return p.by >= -6 && SHAPES[piece][p.rot].every(([dx,dy]) => {
      const x = p.bx + dx, y = p.by + dy;
      return x >= 0 && x < 10 && y < 20 && (y < 0 || !board[y][x]);
    });
  }
  function landing(p) {
    let y = p.by;
    while (fits({ ...p, by:y+1 })) y++;
    return y;
  }
  function swap() {
    if (held) return;
    [piece, hold] = [hold || pull(), piece];
    pose = spawn(); held = true;
  }
  function report() {
    stats.textContent = pieces + ' pieces · ' + lines + ' lines' + (lastDrop ? ' · ' + lastDrop + ' drop' : '');
    mode.textContent = over ? 'New board' : human ? 'Watch bot (F8)' : 'Play myself (F8)';
    timing.textContent = human && manualCount ? 'Your pace: ' + (manualMs / manualCount / 1000).toFixed(1) + ' s/piece' : '';
  }
  function lock(kind, now) {
    if (SHAPES[piece][pose.rot].some(([,dy]) => pose.by + dy < 0)) { over = true; turn = null; report(); return; }
    for (const [dx,dy] of SHAPES[piece][pose.rot]) board[pose.by+dy][pose.bx+dx] = piece;
    board = board.filter(row => row.some(cell => !cell));
    lines += 20 - board.length;
    while (board.length < 20) board.unshift(emptyRow());
    if (human) { manualCount++; manualMs += now - manualStart; manualStart = now; nextGravity = now + 600; }
    else if (turn) planner.locked(turn.bot, turn.holeGain);
    hardStreak = kind === 'hard' ? hardStreak + 1 : 0;
    pieces++; lastDrop = kind; piece = pull(); pose = spawn(); held = false; groundedAt = null; turn = null;
    over = !fits(pose); report();
  }
  function draw() {
    ctx.fillStyle = '#141e1b'; ctx.fillRect(0,0,240,528);
    ctx.fillStyle = '#0b1210'; ctx.fillRect(0,0,240,48);
    function cell(x,y,color) { ctx.fillStyle = color; ctx.fillRect(x*24+1,(y+2)*24+1,22,22); }
    board.forEach((row,y) => row.forEach((v,x) => { if (v) cell(x,y,colors[v]); }));
    if (over) return;
    const floor = landing(pose);
    for (const [dx,dy] of SHAPES[piece][pose.rot]) cell(pose.bx+dx,floor+dy,'#34433d');
    for (const [dx,dy] of SHAPES[piece][pose.rot]) cell(pose.bx+dx,pose.by+dy,colors[piece]);
  }
  function moveTime() { return 2000 * (1 - slider.valueAsNumber / 100); }
  function showPace() {
    pace.textContent = moveTime() ? (moveTime()/1000).toFixed(2) + ' s/piece' : 'Full speed';
    const bot = slider.valueAsNumber;
    document.querySelector('#strategy').textContent = bot + '% bot · ' + (bot >= 90 ? 'Tetris focus' : 'Mixed clears');
    slider.setAttribute('aria-valuetext', pace.textContent);
  }
  try {
    const value = localStorage.getItem('solo.humanness');
    if (value !== null && Number.isFinite(Number(value))) slider.value = value;
  } catch {}
  slider.oninput = () => {
    // Replan from the visible pose when switching styles mid-piece.
    turn = null;
    showPace();
    try { localStorage.setItem('solo.humanness', slider.value); } catch {}
  };

  // Descend in a provisional lane only if the same scored landing, including
  // any spin, is still reachable from there. Try a higher staging row if needed.
  function stage(move, doubt) {
    const start = pose;
    let lane = start.bx;
    if (doubt) {
      const dir = start.bx <= move.bx ? -1 : 1;
      if (fits({ ...start, bx:lane+dir })) lane += dir;
    }
    const from = { ...start, bx:lane };
    const depth = Math.min(landing(from)-2, move.by-3);
    for (let y = doubt ? depth : Math.min(depth, start.by+5); y > start.by; y -= 3) {
      const staged = { ...from, by:y };
      if (doubt && SHAPES[piece].length > 1) {
        const preview = { ...staged, rot:(staged.rot+1)%4 };
        if (fits(preview)) {
          const route = routes(board,piece,preview).find(m => m.bx === move.bx && m.by === move.by &&
            m.rot === move.rot && m.spin === move.spin);
          if (route) return { staged:preview, path:route.path };
        }
      }
      const route = routes(board,piece,staged).find(m => m.bx === move.bx && m.by === move.by &&
        m.rot === move.rot && m.spin === move.spin);
      if (route) return { staged, path:route.path };
    }
    return { staged:start, path:move.path };
  }
  function plan(now) {
    const bot = slider.valueAsNumber;
    const move = planner.choose(board, piece, hold, queue, !held, pose, bot);
    if (!move) { over = true; report(); return; }
    if (move.useHold) swap();
    const deliberate = slider.valueAsNumber < 100;
    const doubt = deliberate && pieces >= nextDoubt && !move.lines && board.slice(0,10).every(r => r.every(v => !v));
    const { staged, path } = deliberate ? stage(move, doubt) : { staged:pose, path:move.path };
    const steps = [];
    let pos = pose, total = 0;
    function add(p, weight) { total += weight; steps.push({ p, at:total }); pos = p; }
    function descend(y) { while (pos.by < y) add({ ...pos, by:pos.by+1 }, 0.30); }
    if (staged.bx !== pos.bx) add({ ...pos, bx:staged.bx }, 1);
    descend(staged.by);
    if (staged.rot !== pos.rot) add(staged, 1.35);
    if (doubt && staged.by > pose.by) nextDoubt = pieces + 4 + Math.floor(Math.random()*5);
    // A longer beat after the approach makes the change of direction visible.
    total += doubt ? 3 : 1.3;
    for (const [key,rot,bx,by] of path) {
      if (key === 'soft') descend(by);
      else add({ rot,bx,by }, key === 'left' || key === 'right' ? 1 : 1.35);
    }
    const soft = hardStreak >= 2 || (deliberate && Math.random() < .22);
    if (soft) descend(move.by);
    total += soft ? 1 : 2;
    for (const step of steps) step.at /= total;
    turn = { steps, i:0, progress:0, last:now, soft, bot, holeGain:move.holeGain };
  }
  function animate(now) {
    if (!over && !human) {
      if (!turn) plan(now);
      if (turn) {
        const ms = moveTime();
        turn.progress += ms ? Math.min(80, now-turn.last)/ms : 1;
        turn.last = now;
        while (turn.i < turn.steps.length && turn.steps[turn.i].at <= turn.progress) pose = turn.steps[turn.i++].p;
        if (turn.progress >= 1) {
          // Every path ends with a straight drop from the last displayed pose.
          pose = { ...pose, by:landing(pose) };
          lock(turn.soft ? 'soft' : 'hard', now);
        }
      }
    } else if (human && !over) {
      if (now >= nextGravity) {
        const down = { ...pose, by:pose.by+1 };
        if (fits(down)) pose = down;
        nextGravity = now + 600;
      }
      if (landing(pose) === pose.by) groundedAt ??= now;
      if (groundedAt !== null && now-groundedAt >= 500) lock('soft', now);
    }
    draw(); requestAnimationFrame(animate);
  }
  function reset() {
    planner = createPlanner();
    bag = []; board = Array.from({ length:20 },emptyRow); piece = next(); queue = Array.from({ length:5 },next);
    pose = spawn(); hold = null; held = false; human = false; over = false; turn = null;
    pieces = lines = hardStreak = manualCount = manualMs = 0; nextDoubt = 3; lastDrop = ''; groundedAt = null;
    report(); draw();
  }
  function switchMode() {
    if (over) { reset(); return; }
    human = !human; turn = null; groundedAt = null; manualStart = performance.now(); nextGravity = manualStart + 600;
    if (human && landing(pose) === pose.by) groundedAt = manualStart;
    report();
  }
  mode.onclick = () => { switchMode(); mode.blur(); };
  document.addEventListener('keydown', e => {
    if (e.code === 'F8') { e.preventDefault(); if (!e.repeat) switchMode(); return; }
    if (!human || over || e.target === slider) return;
    const p = { ...pose }, now = performance.now();
    switch (e.code) {
      case 'ArrowLeft': p.bx--; break;
      case 'ArrowRight': p.bx++; break;
      case 'ArrowDown': p.by++; break;
      case 'ArrowUp': case 'KeyZ': {
        if (SHAPES[piece].length === 1) return;
        const cw = e.code === 'ArrowUp';
        p.rot = (pose.rot + (cw ? 1 : 3)) % 4;
        const kick = KICK_LIST[piece][cw ? 3 : 4][pose.rot].find(([dx,dy]) => fits({rot:p.rot,bx:p.bx+dx,by:p.by+dy}));
        if (!kick) return;
        p.bx += kick[0]; p.by += kick[1]; break;
      }
      case 'KeyC': if (!e.repeat) swap(); groundedAt = null; draw(); return;
      case 'Space': e.preventDefault(); if (!e.repeat) { pose.by = landing(pose); lock('hard',now); draw(); } return;
      default: return;
    }
    e.preventDefault();
    if (fits(p)) pose = p;
    groundedAt = landing(pose) === pose.by ? (groundedAt ?? now) : null;
    draw();
  });
  showPace(); reset(); requestAnimationFrame(animate);
})();
