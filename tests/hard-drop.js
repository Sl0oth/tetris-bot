'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');

// Exercise the userscript's keyboard path against a preview that advances
// if gravity locks the piece first. Also usable against the fast branch.
const file = require.resolve(process.argv[2] || '../tetris-bot.user.js', { paths: [__dirname] });
const source = fs.readFileSync(file, 'utf8').replace('  // debug handle', `
  Object.assign(window, { play:perform, skill, useNaturalLock });
  geo = {};
  grabFrame = () => true;
  readQueue = () => window.preview;
  showsPiece = () => true;
  detectActive = () => null;
`);
const win = { addEventListener() {} };
const queue = [...'OIJST'], board = Array.from({length:20}, () => Array(10).fill(0));
let now, keys, lockAt, cancelAt, forceAt;
class Key { constructor(type, init) { this.type = type; this.code = init.code; } }
const doc = { addEventListener() {}, activeElement: {
  dispatchEvent(e) { keys.push([e.type, e.code, now]); }
}};
function timer(done, ms) {
  now += ms;
  if (now >= forceAt) win.__tbot.CFG.rates.hardDrop = 100;
  if (now >= lockAt) win.preview = queue.slice(1);
  if (now >= cancelAt) win.__tbot.state.on = false;
  done();
}
const random = { getRandomValues(a) { a[0] = 0x80000000; return a; } };
const math = Object.create(Math);
math.random = () => 0.5;
new Function('window','document','KeyboardEvent','performance','setTimeout','crypto','Math',source)(
  win, doc, Key, { now: () => now }, timer, random, math);

const { skill, useNaturalLock } = win;
async function run(human, path, deadline = Infinity, stop = Infinity, change = Infinity, emptyHold = false) {
  const { state, CFG } = win.__tbot;
  now = 0; keys = []; lockAt = deadline; cancelAt = stop; forceAt = change;
  win.preview = queue;
  Object.assign(state, { on:true, cur:'T', hurry:false, msPerRow:Infinity });
  const bot = CFG.botPercent = 100 - human;
  const move = { piece:'T', by:18, useHold:emptyHold, qUsed:+emptyHold, closeCall:true,
    path:path.map(k => [k, 0, 3, 18]) };
  const result = await win.play(move, queue, useNaturalLock(skill(bot).hardShare), null, 0, bot, board);
  const down = keys.filter(([type]) => type === 'keydown').map(([,code]) => code);
  assert.deepEqual(keys.map(([type,code]) => [type,code]),
    down.flatMap(code => [['keydown',code],['keyup',code]]));
  return {result, down};
}
async function test() {
  for (let human = 0; human <= 10; human++) {
    assert.equal(skill(100 - human).hardShare, 1);
    assert.deepEqual(await run(human, [], 180), {result:'hard',down:['Space']});
    assert.deepEqual(await run(human, ['left'], 220), {result:'hard',down:['ArrowLeft','Space']});
    assert.deepEqual(await run(human, ['soft','cw']),
      {result:'hard',down:['ArrowDown','ArrowUp','Space']});
  }
  assert.equal(skill(89).hardShare, 0.97875);
  assert.deepEqual(await run(11, []), {result:'hard',down:['Space']});
  assert.ok(now >= 515);
  assert.deepEqual(await run(50, []), {result:'soft',down:['ArrowDown']});
  assert.deepEqual(await run(10, [], 30), {result:false,down:[]});
  assert.deepEqual(await run(10, ['left'], Infinity, 110), {result:false,down:['ArrowLeft']});
  const rates = win.__tbot.CFG.rates;
  rates.hardDrop = 0;
  assert.deepEqual(await run(0, []), {result:'soft',down:['ArrowDown']});
  rates.hardDrop = 100;
  // Even the slowest style must commit immediately once lined up.
  for (const human of [0, 10, 11, 50, 70, 100]) {
    assert.deepEqual(await run(human, []), {result:'hard',down:['Space']});
    assert.equal(keys[0][2], 0, 'hover at ' + human + '% human');
    assert.deepEqual(await run(human, ['left'], 350), {result:'hard',down:['ArrowLeft','Space']});
    assert.ok(keys[2][2] - keys[1][2] <= 8, 'extra wait after alignment');
  }
  assert.deepEqual(await run(100, ['soft','cw']),
    {result:'hard',down:['ArrowDown','ArrowUp','Space']});
  assert.deepEqual(await run(100, ['left'], 100), {result:false,down:[]});
  assert.deepEqual(await run(100, ['left'], Infinity, 100), {result:false,down:[]});
  // Change a preselected natural lock during the turn. Stop hovering, but
  // never commit if the preview has already advanced to a different piece.
  rates.hardDrop = 0;
  assert.deepEqual(await run(100, [], 180, Infinity, 40), {result:'hard',down:['Space']});
  assert.equal(keys[0][2], 40);
  rates.hardDrop = 0;
  assert.deepEqual(await run(100, [], 40, Infinity, 40), {result:false,down:[]});
  // The preview advances a frame after an empty Hold.
  assert.deepEqual(await run(70, [], 20, Infinity, Infinity, true),
    {result:'hard',down:['KeyC','Space']});
  assert.deepEqual(await run(70, [], Infinity, Infinity, Infinity, true),
    {result:false,down:['KeyC']});
  // Changing to 100% during a soft landing releases Down before Space.
  rates.hardDrop = 0;
  assert.deepEqual(await run(0, [], Infinity, Infinity, 12),
    {result:'hard',down:['ArrowDown','Space']});
  rates.hardDrop = 0;
  assert.deepEqual(await run(0, [], 12, Infinity, 12),
    {result:'soft',down:['ArrowDown']});
  for (const pct of [50, 51]) {
    rates.hardDrop = pct;
    assert.equal((await run(10, [])).result, pct === 50 ? 'soft' : 'hard');
  }
  rates.hardDrop = null;
  assert.equal((await run(10, [])).result, 'hard');
  console.log('Hard drops at 0–10%, tucks, 11% boundary, natural locks, stale previews and stop passed.');
}
test().catch(err => { console.error(err); process.exitCode = 1; });
