'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { newPlayer, lock } = require('../versus');
const source = fs.readFileSync(require.resolve('../tetris-bot.user.js'), 'utf8');
const browser = {};
new Function('window', 'document', source)(browser, {
  currentScript: { hasAttribute: key => key === 'data-solo-engine' }
});
const { createPlanner, bestMove, SHAPES } = browser.soloEngine;

function countHoles(board) {
  let holes = 0;
  for (let x = 0; x < 10; x++) {
    let covered = false;
    for (const row of board) {
      if (row[x]) covered = true;
      else if (covered) holes++;
    }
  }
  return holes;
}

function measure(bot) {
  const clears = [0, 0, 0, 0, 0];
  let added = 0, topouts = 0;
  for (const seed of [97, 451, 709, 1201]) {
    let p = newPlayer('Solo', seed);
    let state = seed;
    const planner = createPlanner(() => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 2 ** 32;
    });
    for (let n = 0; n < 200; n++) {
      const before = countHoles(p.board);
      const move = planner.choose(p.board, p.cur, p.hold, p.queue, true, null, bot);
      // The bad-player end may top out, as beginners do; decent and up may not.
      if (!move || move.by + Math.min(...SHAPES[move.piece][move.rot].map(([, dy]) => dy)) < 0) {
        assert.ok(bot < 50, 'Unexpected top-out at ' + (100 - bot) + '% human');
        topouts++; p = newPlayer('Solo', seed + n); continue;
      }
      lock(p, move);
      const gain = countHoles(p.board) - before;
      assert.equal(move.holeGain, gain);
      planner.locked(bot, gain);
      // A T-spin slot's stem is a covered cell until the T fills it: when a
      // full T-spin removes holes, they weren't mistakes.
      added += Math.max(0, gain) + (move.spin === 2 ? Math.min(0, gain) : 0);
      clears[move.lines]++;
    }
  }
  console.log((100 - bot) + '% human: ' + added + ' new holes, ' + topouts + ' top-outs in 800 pieces; clears by size: ' + clears.slice(1));
  // Doubles are routine, triples and Tetrises both come up, and singles
  // (mostly digging out deliberate holes) stay the minority.
  assert.ok(clears[2] + clears[3] + clears[4] > clears[1] && clears[4]);
  return added;
}

const low = measure(0), mid = measure(50), near = measure(89);
assert.ok(low > mid && mid > near);
assert.ok(800 / mid >= 16 && 800 / mid <= 40, 'Midpoint hole frequency');
const p = newPlayer('Solo', 123), planner = createPlanner(() => 0.5);
// Even a mixed-mode planner with a deliberate mistake due must immediately
// use the strongest move when the slider is dragged down to 0% human.
for (let n = 0; n < 20; n++) planner.locked(0, 0);
const args = [p.board, p.cur, p.hold, p.queue, true, null];
const strip = ({ holeGain, ...move }) => move;
assert.deepEqual(strip(planner.choose(...args, 90)), bestMove(...args));
assert.deepEqual(strip(planner.choose(...args, 100)), bestMove(...args));
// Perfect and good play both take a sure perfect clear.
p.board[19] = ['G','G','G',0,0,0,0,'G','G','G'];
const finish = planner.choose(p.board, 'I', null, [], false, null, 90);
assert.ok(finish.board.every(row => row.every(cell => !cell)));
const instant = planner.choose(p.board, 'I', null, [], false, null, 100);
assert.ok(instant.board.every(row => row.every(cell => !cell)));

// A near-tie can vary on an empty board. Incoming garbage and Instant use the best move.
const opening = newPlayer('variation', 1);
const openingArgs = [opening.board, opening.cur, opening.hold, opening.queue, true, null];
const rollLow = createPlanner(() => 0), rollHigh = createPlanner(() => 0.99);
const alternate = rollLow.choose(...openingArgs, 95), usual = rollHigh.choose(...openingArgs, 95);
assert.ok(alternate.alternate && usual.score - alternate.score <= 8);
assert.ok(alternate.holeGain <= usual.holeGain);
assert.deepEqual(rollLow.choose(...openingArgs, 95, 1), rollHigh.choose(...openingArgs, 95, 1));
assert.deepEqual(rollLow.choose(...openingArgs, 100), rollHigh.choose(...openingArgs, 100));
