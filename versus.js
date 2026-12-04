'use strict';

const { CFG, SHAPES, bestMove, legalMoves, trialRoute, useNaturalLock } = require('./tetris-bot.user.js');
const { resolve, basename, extname } = require('node:path');

function random(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

function sevenBag(seed) {
  const roll = random(seed);
  let bag = [];
  return () => {
    if (!bag.length) {
      bag = Object.keys(SHAPES);
      for (let i = bag.length - 1; i > 0; i--) {
        const j = Math.floor(roll() * (i + 1));
        [bag[i], bag[j]] = [bag[j], bag[i]];
      }
    }
    return bag.pop();
  };
}

const emptyRow = () => Array(10).fill(0);
function newPlayer(name, seed) {
  const next = sevenBag(seed);
  return { name, role: 'BOT', board: Array.from({ length: 20 }, emptyRow), cur: next(),
    hold: null, queue: Array.from({ length: 5 }, next), next, gap: random(seed ^ 0x357af),
    pending: [], pieces: 0, sent: 0, clears: 0, perfects: 0, last: '', out: false, b2b: -1, combo: -1 };
}

function choose(player, baseline, opponent) {
  const { board, cur, hold, queue, pending } = player;
  if (opponent) {
    const moves = legalMoves(board, cur, hold, queue);
    if (!moves.length) return null;
    const index = opponent(structuredClone({ board, cur, hold, queue, incoming: pending.length, moves }));
    if (!Number.isInteger(index) || !moves[index]) throw new Error('Opponent must return a legal move index');
    return moves[index];
  }
  const weight = CFG.w.perfectClear;
  try {
    if (baseline) CFG.w.perfectClear = 0;
    return bestMove(board, cur, hold, queue, true, null, pending.length);
  } finally {
    CFG.w.perfectClear = weight;
  }
}

function lock(player, move) {
  if (!move) { player.out = true; return 0; }
  const board = player.board;
  for (const [dx, dy] of SHAPES[move.piece][move.rot]) {
    board[move.by + dy][move.bx + dx] = move.piece;
  }
  player.board = board.filter(row => row.some(cell => !cell));
  while (player.board.length < 20) player.board.unshift(emptyRow());
  player.pieces++;
  player.hold = move.holdAfter;
  for (let i = 0; i <= move.qUsed; i++) {
    player.cur = player.queue.shift();
    player.queue.push(player.next());
  }
  const perfect = move.lines > 0 && player.board.every(row => row.every(cell => !cell));
  if (perfect) player.perfects++;
  player.clears += move.lines;
  player.last = perfect ? 'Perfect clear' : move.spin === 2 && move.lines ? 'T-spin' :
    ['', 'Single', 'Double', 'Triple', 'Quad'][move.lines];
  return attackOf(player, move, perfect);
}

// TETR.IO multiplayer attack (Season 2 defaults): base lines, +1 per attack
// while back-to-back, combo multiplier rounded down, and Surge: from a B2B
// streak of 4 it stores one line per level, released when the streak breaks.
const ALL_CLEAR = 5;   // Season 2 value; it was 10 in Season 1
function attackOf(player, move, perfect) {
  if (!move.lines) { player.combo = -1; return 0; }
  player.combo++;
  const spin = move.spin === 2 || (move.spin === 1 && move.lines);
  const base = move.spin === 2 ? [0, 2, 4, 6][move.lines] : [0, 0, 1, 2, 4][move.lines];
  let attack = base, surge = 0;
  if (move.lines === 4 || spin || perfect) {
    player.b2b++;
    if (player.b2b >= 1) attack += 1;
  } else {
    if (player.b2b >= 4) surge = player.b2b;
    player.b2b = -1;
  }
  const c = player.combo;
  attack = attack ? Math.floor(attack * (1 + 0.25 * c)) : c >= 2 ? Math.floor(Math.log(1 + 1.25 * c)) : 0;
  return attack + surge + (perfect ? ALL_CLEAR : 0);
}

// Both players lock before attacks resolve. Old garbage is canceled first.
// Simultaneous outgoing attacks cross-cancel, then arrive on the next lock.
function exchange(players, attacks) {
  const outgoing = players.map((p, i) => {
    const canceled = Math.min(attacks[i], p.pending.length);
    p.pending.splice(0, canceled);
    for (const gap of p.pending) {
      if (p.board.shift().some(Boolean)) p.out = true;
      p.board.push(Array.from({ length: 10 }, (_, x) => x === gap ? 0 : 'G'));
    }
    p.pending = [];
    return attacks[i] - canceled;
  });
  const crossed = Math.min(...outgoing);
  players.forEach((p, i) => {
    const net = outgoing[i] - crossed;
    if (!net) return;
    p.sent += net;
    players[1 - i].pending = Array(net).fill(Math.floor(p.gap() * 10));
  });
}

const LIMIT = 100;
function step(players, opponent) {
  const moves = players.map((p, i) => choose(p, i === 1, i === 1 && opponent));
  return resolveTurn(players, moves);
}

function resolveTurn(players, moves) {
  exchange(players, players.map((p, i) => lock(p, moves[i])));
  if (players.some(p => p.out)) {
    return players[0].out === players[1].out ? 'Draw' : players.find(p => !p.out).name;
  }
  if (players[0].pieces < LIMIT) return null;
  return players[0].sent === players[1].sent ? 'Draw' :
    players[players[0].sent > players[1].sent ? 0 : 1].name;
}

// Frame positions use the search's actual SRS path, including kicks and tucks.
// The local referee locks both pieces after both motion sequences finish.
function motion(player, move) {
  if (!move) return null;
  const shape = SHAPES[move.piece], frames = [];
  let x = 3, y = -2, rot = 0, at = 0;
  function frame(delay) {
    at += delay;
    frames.push({ at, cells: shape[rot].map(([dx, dy]) => [x + dx, y + dy]) });
  }
  frame(0);
  const trial = !move.lines && !move.spin && Math.random() < 0.14
    ? trialRoute(player.board, move, null, player.pending.length) : null;
  if (trial) {
    for (const key of [...trial.out, ...trial.back]) {
      if (key === 'left') x--;
      if (key === 'right') x++;
      if (key === 'cw') rot = (rot + 1) % 4;
      if (key === 'ccw') rot = (rot + 3) % 4;
      frame(50);
      if (frames.length === trial.out.length + 1) at += 130;
    }
  }
  for (const [, r, bx, by] of move.path || []) {
    rot = r; x = bx; y = by;
    frame(45);
  }
  rot = move.rot; x = move.bx;
  // The arena bots play at full strength but let a few pieces lock slowly.
  const soft = useNaturalLock(0.8);
  if (soft && move.path) {
    while (y < move.by) { y++; frame(20); }
  }
  y = move.by;
  frame(35);
  return { piece: move.piece, drop: soft ? 'soft' : 'hard', frames, duration: at + (soft ? 150 : 55) };
}

function benchmark(referencePath, count = '10', firstSeed = '1') {
  const rounds = Number(count), seed = Number(firstSeed);
  if (!referencePath || !Number.isSafeInteger(rounds) || rounds < 1 ||
      !Number.isSafeInteger(seed) || seed < 0 || seed + rounds > 2 ** 32) {
    throw new Error('Usage: node versus.js --benchmark previous-bot.cjs [rounds] [firstSeed]');
  }
  const reference = require(resolve(referencePath));
  if (typeof reference.bestMove !== 'function') throw new Error('Reference must export bestMove');
  const totals = { current: 0, previous: 0, draws: 0 };
  for (let round = 0; round < rounds; round++) {
    const players = ['current', 'previous'].map(name => newPlayer(name, seed + round));
    let result;
    while (!result) {
      const moves = players.map((p, i) => (i ? reference.bestMove : bestMove)(
        p.board, p.cur, p.hold, p.queue, true, null, p.pending.length));
      result = resolveTurn(players, moves);
    }
    totals[result === 'Draw' ? 'draws' : result]++;
    console.log(JSON.stringify({ seed: seed + round, result, totals, players:
      players.map(({ name, sent, perfects, out, pieces }) => ({ name, sent, perfects, out, pieces })) }));
  }
}

function serve() {
  const http = require('node:http');
  const fs = require('node:fs');
  const opponentPath = process.argv[2];
  const opponent = opponentPath ? require(resolve(opponentPath)) : null;
  if (opponentPath && typeof opponent !== 'function') throw new Error('Opponent module must export a function');
  const names = ['SirStacksALot', opponentPath ? basename(opponentPath, extname(opponentPath)) + ' (guest)' : 'BinChicken'];
  const html = fs.readFileSync(resolve(__dirname, 'arena.html'));
  const views = [new Set(), new Set()];
  const wins = [0, 0];
  let seed = require('node:crypto').randomInt(2 ** 32), round = 0, players, result, error;
  let stopTimer, motions = null, motionStart = 0;
  function stopWhenEmpty(delay) {
    clearTimeout(stopTimer);
    if (views.every(v => !v.size)) stopTimer = setTimeout(() => process.exit(0), delay);
  }
  function startRound() {
    round++;
    seed = (seed + 1) >>> 0;
    players = names.map(name => newPlayer(name, seed));
    result = null;
  }
  startRound();
  function snapshot() {
    return { arena: 'brave-bot-duel', opponentPath: opponentPath ? resolve(opponentPath) : null,
      seed, round, limit: LIMIT, wins, result, error, connected: views.map(v => v.size),
      motions, elapsed: motions ? Date.now() - motionStart : 0,
      players: players.map(({ board, name, role, cur, hold, queue, pending, pieces, sent, clears, perfects, last, out }) =>
        ({ board, name, role, cur, hold, queue, incoming: pending.length, pieces, sent, clears, perfects, last, out })) };
  }
  function broadcast() {
    const event = 'data: ' + JSON.stringify(snapshot()) + '\n\n';
    for (const clients of views) for (const client of clients) client.write(event);
  }
  function tick() {
    if (!error && views.every(v => v.size)) {
      if (result) startRound();
      try {
        const moves = players.map((p, i) => choose(p, i === 1, i === 1 && opponent));
        motions = players.map((p, i) => motion(p, moves[i]));
        motionStart = Date.now();
        broadcast();
        setTimeout(() => {
          result = resolveTurn(players, moves);
          motions = null;
          const winner = names.indexOf(result);
          if (winner !== -1) wins[winner]++;
          broadcast();
          setTimeout(tick, result ? 4000 : 90);
        }, Math.max(...motions.map(m => m?.duration || 0)));
        return;
      } catch (err) { error = err.message; console.error(err); }
      broadcast();
    }
    setTimeout(tick, result ? 4000 : 160);
  }
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/state') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify(snapshot()));
    }
    if (url.pathname === '/events' && ['1', '2'].includes(url.searchParams.get('seat'))) {
      const clients = views[Number(url.searchParams.get('seat')) - 1];
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      clients.add(res);
      clearTimeout(stopTimer);
      res.on('close', () => { clients.delete(res); broadcast(); stopWhenEmpty(15000); });
      broadcast();
      return;
    }
    if (url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(html);
    }
    res.writeHead(404); res.end();
  });
  server.listen(4317, '127.0.0.1', () => {
    console.log('Bot duel on http://127.0.0.1:4317');
    stopWhenEmpty(90000);
    tick();
  });
}

if (require.main === module) {
  if (process.argv[2] === '--benchmark') benchmark(...process.argv.slice(3));
  else serve();
}
module.exports = { newPlayer, lock, exchange, step };
