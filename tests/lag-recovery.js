'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');

// Use the real input and recovery loop with a virtual timer and camera.
const src = fs.readFileSync(require.resolve('../tetris-bot.user.js'), 'utf8')
  .replace('  // debug handle', `
    window.run = loop;
    window.pause = sleep;
    window.confirm = recoverBoard;
    window.recover = beginRecovery;
    status = msg => { state.msg = msg; };
    grabFrame = () => !!(frame = window.screen);
    calibrate = () => ({ x0:100, y0:50, cell:20 });
    detectActive = () => window.screen.active;
    readQueue = () => window.screen.queue;
    readHoldState = () => window.screen.hold;
    readBoard = () => window.screen.board;
    readGarbagePressure = () => 0;
    planner.choose = (...args) => window.choose(...args);
  `);
const win = { addEventListener() {} };
let now = 0, tick = () => {};
const keys = [];
const doc = { addEventListener() {}, activeElement: {
  dispatchEvent(e) { keys.push([e.type, e.code]); }
}};
class Key { constructor(type, init) { this.type = type; this.code = init.code; } }
function timeout(resolve, ms) {
  now += ms;
  assert.ok(now < 30000, 'recovery loop never finished');
  tick(ms);
  resolve();
}
new Function('window', 'document', 'performance', 'setTimeout', 'KeyboardEvent', src)(
  win, doc, { now: () => now }, timeout, Key);
const {state, CFG} = win.__tbot;
const empty = () => Array.from({length:20}, () => Array(10).fill(0));
const pose = y => ({ p:'O', cells:[[y,6],[y,7],[y+1,6],[y+1,7]] });
const fresh = () => ({ active:pose(3), hold:'L', queue:[...'TSIJZ'], board:empty() });
async function test() {
  CFG.botPercent = 100;
  CFG.maxPps = 0;
  state.on = true;
  await win.pause(3000); // Intentional slow play is not a stall.
  win.screen = fresh();
  for (const change of [
    f => { f.board[19][0] = 1; }, f => { f.hold = 'locked'; },
    f => { f.queue[4] = 'O'; }, f => { f.active = pose(2); },
    f => { f.active = null; }, f => { f.board[19].fill(1); },
  ]) {
    win.screen = fresh();
    win.recover('test');
    tick = () => { win.screen = fresh(); change(win.screen); };
    assert.equal(await win.confirm(), false);
    assert.equal(state.cur, null);
  }
  win.screen = fresh();
  tick = () => { win.screen.active = pose(4); };
  assert.equal(await win.confirm(), true);
  assert.equal(state.curPos.by, 4);
  assert.equal(keys.length, 0);

  for (const [first,code] of [['left','ArrowLeft'],['soft','ArrowDown']]) {
    keys.length = 0;
    now = 0;
    win.screen = fresh();
    Object.assign(state, {on:true, cur:'O', q:win.screen.queue, expected:empty(), hold:'L',
      hurry:false, recovering:false, trace:[], slowSoft:2});
    let plans = 0, missing = 0;
    win.choose = (board, p, hold, q, canHold, start) => {
      if (++plans === 1) return {piece:p, path:[[first,0,4,3],['right',0,5,3]], by:18, qUsed:0};
      assert.equal(plans, 2);
      assert.equal(board[19][1], 1);
      assert.equal(hold, 'S');
      assert.equal(q.join(''), 'IJZTL');
      assert.equal(start.by, 6);
      assert.equal(state.slowSoft, 2, 'a stall is not a slow soft drop');
      assert.equal(state.hurry, true);
      return {piece:p, path:[], by:18, qUsed:0};
    };
    tick = () => {
      if (keys.length === 1) {
        now += 6450;
        win.screen = null;
      } else if (keys.length === 2 && ++missing === 4) {
        win.screen = fresh();
        win.screen.board[19][1] = 1;
        win.screen.active = pose(6);
        win.screen.hold = 'S';
        win.screen.queue = [...'IJZTL'];
      } else if (keys.length === 4) state.on = false;
    };
    await win.run();
    assert.deepEqual(keys,[['keydown',code],['keyup',code],['keydown','Space'],['keyup','Space']]);
    assert.equal(state.trace.find(e=>e.ev==='recover').lateMs,6450);
    assert.equal(state.trace.filter(e=>e.ev==='recovered').length,1);
    assert.equal(state.running,false);
  }
  state.on = true;
  win.recover('cancellation');
  tick = () => win.__tbot.toggle();
  assert.equal(await win.confirm(),false);
  assert.equal(state.on,false);
  assert.equal(keys.length,4);
  console.log('Lag recovery passed: stalled taps and Down, missing frames, new stack, queue, hold, gravity and F8.');
}
test().catch(e => { console.error(e); process.exitCode = 1; });
