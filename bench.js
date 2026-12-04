// Head-to-head of two bot versions under the local referee's TETR.IO attack rules.
// node bench.js <botA.js> <botB.js> [rounds=6] [pieces=150] [firstSeed=1] [royale=0]
// royale=N: every N pieces both players also receive the same 1-4 rows of
// garbage from "other players", as in a crowded free-for-all.
'use strict';
const path = require('node:path');
const [ , , pathA, pathB, rounds = '6', limit = '150', first = '1', royale = '0'] = process.argv;
const { newPlayer, lock, exchange } = require(path.join(__dirname, 'versus.js'));
const bots = [require(path.resolve(pathA)), require(path.resolve(pathB))];
const names = ['A ' + path.basename(pathA), 'B ' + path.basename(pathB)];
function rng(seed) { return () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32; }

const total = names.map(() => ({ wins: 0, sent: 0, pieces: 0, tops: 0, pcs: 0, quads: 0, tsds: 0 }));
let draws = 0;
for (let r = 0; r < +rounds; r++) {
  const seed = +first + r, extra = rng(seed ^ 0x9e3779b9);
  const players = names.map(n => newPlayer(n, seed));
  let result = null;
  while (result === null) {
    const moves = players.map((p, i) => bots[i].bestMove(p.board, p.cur, p.hold, p.queue, true, null, p.pending.length));
    const attacks = players.map((p, i) => {
      const m = moves[i];
      if (!m || bots[i].SHAPES[m.piece][m.rot].some(([, dy]) => m.by + dy < 0)) { p.out = true; return 0; }
      if (m.lines === 4) p.quads = (p.quads || 0) + 1;
      if (m.spin === 2 && m.lines === 2) p.tsds = (p.tsds || 0) + 1;
      return lock(p, m);
    });
    exchange(players, attacks);
    if (+royale && players[0].pieces % +royale === 0) {
      const rows = 1 + Math.floor(extra() * 4), gap = Math.floor(extra() * 10);
      for (const p of players) p.pending.push(...Array(rows).fill(gap));
    }
    if (players.some(p => p.out)) result = players[0].out === players[1].out ? 'draw' : players[0].out ? 1 : 0;
    else if (players[0].pieces >= +limit) result = players[0].sent === players[1].sent ? 'draw' : players[0].sent > players[1].sent ? 0 : 1;
  }
  if (result === 'draw') draws++; else total[result].wins++;
  players.forEach((p, i) => Object.assign(total[i], { sent: total[i].sent + p.sent, pieces: total[i].pieces + p.pieces,
    tops: total[i].tops + (p.out ? 1 : 0), pcs: total[i].pcs + p.perfects, quads: total[i].quads + (p.quads || 0), tsds: total[i].tsds + (p.tsds || 0) }));
}
console.log(JSON.stringify({ seeds: [+first, +first + +rounds - 1], royale: +royale, draws,
  players: names.map((n, i) => ({ name: n, ...total[i], app: +(total[i].sent / total[i].pieces).toFixed(3) })) }));
