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
let now, keys, lockAt, cancelAt;
class Key { constructor(type, init) { this.type = type; this.code = init.code; } }
const doc = { addEventListener() {}, activeElement: {
  dispatchEvent(e) { keys.push([e.type, e.code, now]); }
}};
function timer(done, ms) {
  now += ms;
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
async function run(human, path, deadline = Infinity, stop = Infinity) {
  const { state, CFG } = win.__tbot;
  now = 0; keys = []; lockAt = deadline; cancelAt = stop;
  win.preview = queue;
  Object.assign(state, { on:true, cur:'T', hurry:false, msPerRow:Infinity });
  const bot = CFG.botPercent = 100 - human;
  const move = { piece:'T', by:18, qUsed:0, closeCall:true,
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
  assert.deepEqual(await run(100, []), {result:'hard',down:['Space']});
  for (const pct of [50, 51]) {
    rates.hardDrop = pct;
    assert.equal((await run(10, [])).result, pct === 50 ? 'soft' : 'hard');
  }
  rates.hardDrop = null;
  assert.equal((await run(10, [])).result, 'hard');
  console.log('Hard drops at 0–10%, tucks, 11% boundary, natural locks, stale previews and stop passed.');
}
test().catch(err => { console.error(err); process.exitCode = 1; });
