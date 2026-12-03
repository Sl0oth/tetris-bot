# tetris-bot

A bot for [TETR.IO](https://tetr.io), packaged as a Tampermonkey userscript. It reads the game straight off the screen and plays with simulated key presses. It never touches the game's code or its network traffic.

It's built for **Zen mode** and plays for score. It builds a clean stack with no holes, keeps column 10 open as a well, and clears with **Tetrises only** to keep back-to-back chains going.

## Install

1. Install [Tampermonkey](https://www.tampermonkey.net/) in your browser.
2. Create a new script, paste in [`tetris-bot.user.js`](tetris-bot.user.js), and save it.
3. Open [tetr.io](https://tetr.io) and start Zen mode.
4. Press **F8** to turn the bot on or off. You can also click the badge in the bottom-left corner.

If you've changed TETR.IO's default controls, press **F9** and press your own key for each action when asked. The keys are saved in your browser.

## How it works

- **Screen reading:** it finds the board on the WebGL canvas, then reads the stack, the falling piece, the hold box and the 5-piece queue by colour.
- **Search:** a beam search over the current piece, the full queue and hold (6 pieces deep). It scores positions on holes, surface bumpiness, shafts outside the well, Tetris readiness and height. Clearing 1 to 3 lines is heavily penalised. The two exceptions are digging out holes and avoiding a top-out.
- **Staying in sync:** it plays from its own copy of the board. That copy gets corrected whenever the screen shows a different board in three reads in a row (this filters out animations). If it loses track, it watches the screen until it finds the falling piece. It never presses keys blindly.

## Development

| File | Purpose |
| --- | --- |
| `tetris-bot.user.js` | The userscript (the whole bot) |
| `sim.js` | Offline simulator that runs the bot's own search on random 7-bag games: `node sim.js [pieces] [seeds] [jsonOverrides]`. Set `NOISE=0.03` to misplace 3% of moves, or `MESSY=8` to start on 8 rows of junk. |
| `devrun.py` | Injects the script into a Brave/Chrome started with `--remote-debugging-port=9222`, the same way Tampermonkey would, then reloads tetr.io |
| `hotreload.py` | Re-runs the script in the open page without reloading it |
| `cdp.py` | Takes screenshots, runs JS, clicks and presses keys in the debug browser |
| `winsize.py` | Resizes the debug browser window |

The Python helpers need `pip install playwright`.

## Fair play

Bots aren't welcome in TETR.IO's public modes (Quick Play, Tetra League). Use this in Zen, solo modes, or private rooms where everyone knows it's a bot.
