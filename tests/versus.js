'use strict';
const assert = require('node:assert/strict');
const { newPlayer, lock, exchange, step } = require('../versus');
const { bestMove, CFG } = require('../tetris-bot.user.js');

const pair = () => ['left', 'right'].map(name => newPlayer(name, 42));
const [left, right] = pair();
for (let i = 0; i < 70; i++) assert.equal(left.next(), right.next());
exchange([left, right], [4, 2]);
assert.equal(left.sent, 2);
assert.equal(right.pending.length, 2);
assert.equal(right.pending[0], right.pending[1]);
const gap = right.pending[0];
exchange([left, right], [0, 1]);
assert.equal(right.board[19].filter(Boolean).length, 9);
assert.equal(right.board[19][gap], 0);
assert.equal(right.pending.length, 0);
right.board[0][1] = 'T';
right.pending = [2];
exchange([left, right], [0, 0]);
assert.equal(right.out, true);

// An I completes the bottom row. The perfect-clear search should take it
// even though the old scoring heavily penalized single-line clears.
const p = newPlayer('pc', 5);
p.board[19] = ['G','G','G',0,0,0,0,'G','G','G'];
const m = bestMove(p.board, 'I', null, [], false);
assert.equal(m.lines, 1);
assert.equal(lock(p, m), 5);   // TETR.IO Season 2 all clear
assert.equal(p.perfects, 1);
assert.ok(p.board.every(row => row.every(cell => !cell)));

// The first horizontal I clears one row and leaves the other for the next I.
const setup = newPlayer('finish', 6);
setup.board[18] = setup.board[19] = ['G','G','G',0,0,0,0,'G','G','G'];
const first = bestMove(setup.board, 'I', null, ['I'], false);
assert.equal(first.lines, 1);
const second = bestMove(first.board, 'I', null, [], false);
assert.equal(second.lines, 1);
assert.ok(second.board.every(row => row.every(cell => !cell)));

const empty = newPlayer('practice', 7).board;
const preview = ['I','S','J','Z','L'];
const best = bestMove(empty, 'T', 'O', preview);
const alternate = bestMove(empty, 'T', 'O', preview, true, null, 0, true);
assert.ok(alternate.alternate && alternate.score < best.score);
assert.notDeepEqual(alternate.board, best.board);
assert.deepEqual(bestMove(empty, 'T', 'O', preview, true, null, 1, true),
                 bestMove(empty, 'T', 'O', preview, true, null, 1));
assert.deepEqual(bestMove(setup.board, 'I', null, ['I'], false, null, 0, true), first);

const players = pair(), originalWeight = CFG.w.perfectClear;
let usedGuest = false;
step(players, state => {
  usedGuest = true;
  state.moves[0].lines = 100;
  return 0;
});
assert.ok(usedGuest);
assert.equal(players[1].pieces, 1);
assert.equal(players[1].clears, 0);
assert.throws(() => step(players, () => -1), /legal move index/);
assert.equal(CFG.w.perfectClear, originalWeight);
console.log('Versus garbage, perfect clears and guest moves passed.');
