'use strict';
const assert = require('node:assert/strict');
const { CFG, createPlanner, skill, legalMoves } = require(require.resolve(
  process.argv[2] || '../tetris-bot.user.js', { paths: [__dirname] }));
const rows = (...r) => [...Array(20 - r.length).fill('..........'), ...r]
  .map(s => [...s].map(c => +(c === '#')));
const ready = rows('####......', '###...####', '####.#####');
const board = rows();
const queue = [...'IJLZS'];
const choose = (b, p, h, bot = 95, pressure = 0, canHold = true, roll = 0.42) =>
  createPlanner(() => roll).choose(b, p, h, queue, canHold, null, bot, pressure);
assert.deepEqual(CFG.rates, { hardDrop:null, tSpin:null, mistake:null });
const auto = choose(ready, 'T', 'O');
assert.equal(auto.spin, 2);
for (const bot of [0, 50, 100]) {
  CFG.rates.hardDrop = 33;
  assert.equal(skill(bot).hardShare, 0.33);
  CFG.rates.mistake = 0;
  CFG.rates.tSpin = 0;
  assert.equal(choose(ready, 'T', 'O', bot).spin, 0);
  CFG.rates.tSpin = 100;
  const held = choose(ready, 'O', 'T', bot);
  assert.equal(held.useHold, true);
  assert.equal(held.spin, 2);
  assert.equal(held.lines, 2);
  assert.equal(choose(ready, 'O', 'T', bot, 0, false).spin, 0);
  assert.equal(choose(board, 'T', 'O', bot).spin, 0);
  assert.ok(!choose(board, 'L', 'S', bot).mistake);
  CFG.rates.mistake = 100;
  assert.equal(choose(ready, 'T', 'O', bot).spin, 2);
  const slip = choose(board, 'L', 'S', bot);
  assert.equal(slip.mistake, true);
  assert.equal(slip.holeGain, 1);
  assert.ok(legalMoves(board, 'L', 'S', queue).some(m =>
    m.piece === slip.piece && JSON.stringify(m.path) === JSON.stringify(slip.path)));
  assert.ok(!choose(board, 'L', 'S', bot, 1).mistake);
  assert.ok(!choose(rows(...Array(10).fill('#.........')), 'L', 'S', bot).mistake);
}
CFG.rates.mistake = 25;
CFG.rates.tSpin = 70;
for (const roll of [0.24, 0.25, 0.69, 0.70]) {
  assert.equal(!!choose(board, 'L', 'S', 100, 0, true, roll).mistake, roll < 0.25);
  assert.equal(!!choose(ready, 'T', 'O', 100, 0, true, roll).spin, roll < 0.70);
}
Object.assign(CFG.rates, { hardDrop:null, tSpin:null, mistake:null });
assert.deepEqual(choose(ready, 'T', 'O'), auto);
console.log('Spin and mistake overrides, independent percentages, legal paths, safety and Auto passed.');
