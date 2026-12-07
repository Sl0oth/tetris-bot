const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Synthetic orange frame with a wide meter, clipped corners and a gray Hold.
// No captured player names, chat or game pixels are needed for this fixture.
const source = fs.readFileSync(path.join(__dirname, '..', 'tetris-bot.user.js'), 'utf8');
const width = 780, height = 540, pixels = new Uint8Array(width * height * 4);
function rect(x, y, w, h, rgb) {
  for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++)
    pixels.set(rgb, (j * width + i) * 4);
}
function reader() {
  const ctx = {
    clearRect() {}, drawImage() {},
    getImageData(x, y, w, h) {
      const data = new Uint8Array(w * h * 4);
      for (let j = 0; j < h; j++) {
        const offset = ((y + j) * width + x) * 4;
        data.set(pixels.subarray(offset, offset + w * 4), j * w * 4);
      }
      return { width:w, height:h, data };
    },
  };
  const document = { addEventListener() {}, getElementById: () => ({width, height}),
    createElement: () => ({ getContext: () => ctx }) };
  const window = { addEventListener() {} };
  vm.runInNewContext(source, {window, document});
  const bot = window.__tbot;
  bot.grabFrame(true);
  bot.geo = bot.calibrate();
  return bot;
}
const amber = [201, 126, 84], green = [0, 230, 150], purple = [85, 50, 230];
function draw(x, y, c, meter) {
  const end = y + 20*c, right = x + 10*c;
  rect(x-4, y, 4, 20*c, amber);
  rect(right, y, 6, 20*c, amber);
  if (meter) rect(x-Math.round(1.3*c), y, Math.ceil(0.6*c), 20*c, amber);
  rect(x, end, 10*c, 5, amber);
  for (let i = 0; i < 5; i++) {
    rect(x, end-5+i, i+1, 1, amber);
    rect(right-i-1, end-5+i, i+1, 1, amber);
    rect(right+c, y+(2+3*i)*c, 4*c, c, green);
  }
  rect(x+3*c, y+4*c, c, c, purple);
  rect(x+3*c, y+5*c, 3*c, c, purple);
  rect(x-5*c, y+2*c, 2*c, c, [70,70,70]);
}
draw(100, 90, 10, true);
assert.equal(reader().geo, null, 'ignore miniature boards');
draw(450, 36, 20, false);
assert.equal(reader().geo, null, 'ignore a right-side board without the wide meter');
draw(450, 36, 20, true);
const bot = reader();
for (const full of [true, false]) {
  bot.grabFrame(full);
  bot.geo = bot.calibrate();
  assert.equal(bot.geo.x0, 450);
  assert.equal(bot.geo.cell, 20);
  assert.equal(bot.readQueue().join(''), 'IIIII');
  assert.equal(bot.readHoldState(), 'locked');
  const active = bot.detectActive();
  assert.equal(active.p, 'J');
  assert.ok(bot.readBoard(active).flat().every(v => !v));
}
rect(350, 76, 40, 20, green);
bot.grabFrame();
assert.equal(bot.readHold(), 'I');
rect(670, 56, 105, 300, [0,0,0]);
assert.equal(reader().geo, null, 'never accept a frame missing its previews');
console.log('Amber frame, player selection, hold, previews and cached tracking passed.');
