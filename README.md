# tetris-bot

A bot for [TETR.IO](https://tetr.io), packaged as a Tampermonkey userscript. It reads the game straight off the screen and plays with simulated key presses. It never touches the game's code or its network traffic.

It plays Zen and private versus rooms. It aims for a clean stack, keeps column 10 open for Tetrises, and digs or clears earlier when the board or incoming garbage calls for it.

## Install

1. Install [Tampermonkey](https://www.tampermonkey.net/) in your browser.
2. Create a new script, paste in [`tetris-bot.user.js`](tetris-bot.user.js), and save it.
3. Open [tetr.io](https://tetr.io) and start Zen mode or a private custom room where everyone knows a bot is playing.
4. Press **F8** to turn the bot on or off. You can also click the badge in the bottom-left corner.

If you've changed TETR.IO's default controls, press **F9** and press your own key for each action when asked (including rotate 180 and soft drop). The keys are saved in your browser.

Press **F10** to set a maximum speed in pieces per second (0.25–20; 0 means unlimited). The setting is saved in the browser. Set it before starting: changing speed does not pause the game. This is a cap, so actual speed can be lower when reading or searching takes longer. Gravity keeps running during the wait; a very low cap may cause pieces to lock before the bot can move them.

Recommended TETR.IO settings:
- **Config → Handling → SDF: ∞.** Tucks and spins need instant soft drop. If soft drop is slow, the bot turns them off by itself and says so on its badge.
- **Video:** board bounciness and damage shakiness all the way down, action text off. The bot copes with them, but steady visuals mean fewer re-reads.

## How it works

- **Screen reading:** it finds the board on the WebGL canvas, then reads the stack, the falling piece, the hold box and the 5-piece queue by colour.
- **Moves:** a BFS over every pose a piece can reach with TETR.IO's SRS+ kicks (left/right, CW/CCW/180, soft drop), so it can tuck and spin. Each move uses the shortest key sequence.
- **Search:** a beam search over the current piece, the full queue and hold (6 pieces deep). It scores positions on holes, surface bumpiness, shafts outside the well, Tetris readiness and height. Clearing 1 to 3 lines is heavily penalised. The two exceptions are digging out holes and avoiding a top-out.
- **Staying in sync:** it plays from its own copy of the board. That copy gets corrected whenever the screen shows a different board in three reads in a row (this filters out animations). If it loses track, it watches the screen until it finds the falling piece. It never presses keys blindly. Keys go out with one event-loop turn between them. Sending them faster gets inputs dropped.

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

For a simple garbage stress test, run `GARBAGE_EVERY=20 GARBAGE_ROWS=2 node sim.js 500 3`. It adds rows with a shared random gap on a schedule; it does not model attack cancellation or multiplayer rules. The screen reader recognizes solid gray garbage in the default skin and resynchronizes after the stack rises. When it recognizes red incoming garbage in the framed versus meter, the search relaxes its penalty on doubles and triples. Other meter colors and precise attack timing are not modeled. A two-player private-room test verified sending and receiving garbage, including a short run after four incoming rows; longer matches, other skins, and different room layouts have not been qualified. Keep the game tab in the foreground, since background rendering and timers can disrupt screen reading and inputs.

## Fair play

Bots aren't welcome in TETR.IO's public modes (Quick Play, Tetra League). Use this in Zen, solo modes, or private rooms where everyone knows it's a bot.
