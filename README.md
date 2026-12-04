# tetris-bot

A bot for [TETR.IO](https://tetr.io), packaged as a Tampermonkey userscript. It reads the game straight off the screen and plays with simulated key presses. It never touches the game's code or its network traffic.

It plays Zen and private versus rooms. It aims for a clean stack, keeps column 10 open for Tetrises, and digs or clears earlier when the board or incoming garbage calls for it.

Above 0% human, the versus search gives earlier attacks more weight. On a stack up to four rows high, it also checks for a perfect clear within the next three placements. When the garbage meter is red, it only pursues a perfect clear it can finish on the current piece.

## Multiplayer in Brave

Open [solo practice](solo.html) in Brave. The **Humanness** slider defaults to Human on the right, about two seconds per piece. Watch the approach, pause, turn and final drop. Some pieces line up in a provisional lane near the stack before changing columns. The left end runs at full speed. **Play myself (F8)** hands you the current piece and shows your average placement time. Press F8 again to return control to the bot.

The solo board and TETR.IO panel share the same **Humanness** scale. At **0% human (Instant)**, the bot is a pure Tetris stacker. It has no deliberate mistakes, pauses, second guesses, slow locks or perfect-clear hunting. It clears fewer than four lines only to dig out a hole, to survive a tall stack, or to cancel red incoming garbage. From 1% to 10% human it uses the same Tetris-focused search and also takes perfect clears. Above 10% it plans ahead for doubles, sets up triples, and takes a Tetris when an I arrives for a ready stack. It occasionally covers an empty cell on purpose, and most of its singles dig those out. On a low stack it aims for one new hole about every ten pieces at the Human end and every twenty at the midpoint.

For a private duel when ready, run the following with Brave, Python and Playwright installed:

```powershell
.\start-duel.ps1 -Duel
```

The launcher opens both dedicated Brave profiles, creates a private room, joins the second account and starts a match at 2 PPS. Both bots play at the same time. If the site requests sign-in, finish it in the corresponding window. The launcher prints each seat's placement count and closes the test windows after the result. To open one player for a friend's room, use `./start-duel.ps1 -Seat 2 -Room ABCD` with the actual room code. Use identities approved by TETR.IO for online bot play. [TETR.IO support](https://tetr.io/about/support/)

### Optional local practice

Run `.\start-duel.ps1 -Local` for an offline duel. **SirStacksALot** plays the current search with a perfect-clear bonus. **BinChicken** plays the same search with that bonus disabled. Both have visible BOT labels in the practice arena.

Each bot gets the same seeded seven-bag sequence and one placement per turn. Singles, doubles, triples and quads send 0, 1, 2 and 4 rows. Full T-spins send two rows per cleared line and perfect clears add 10 rows. Each attack cancels pending garbage first, then simultaneous attacks cancel each other. Remaining garbage reaches the opponent on their next lock. The local rules omit gravity, combo and back-to-back bonuses. A top-out ends the round. After 100 placements each, net garbage sent decides the winner, with ties scored as draws. The next round starts automatically after four seconds.

Close both match windows to stop the server after 15 seconds. To play a friend's strategy, close the running match, wait for it to stop, then run:

```powershell
.\start-duel.ps1 -Local -Opponent .\friend-bot.cjs
```

Supply a trusted local CommonJS module that exports a synchronous function. It receives `{ board, cur, hold, queue, incoming, moves }` and returns the integer index of its chosen legal move. The board has 20 rows from top to bottom, with 0 for empty, a piece letter for a block and G for garbage. Each move includes its resulting 0/1 board, cleared line count, spin, piece, rotation, position and hold decision. For example, this simple opponent chooses the first placement with the highest immediate line count:

```js
module.exports = ({ moves }) => moves.reduce((best, move, index) =>
  move.lines > moves[best].lines ? index : best, 0);
```

## Userscript install (approved TETR.IO bots)

1. Install [Tampermonkey](https://www.tampermonkey.net/) in your browser.
2. Open the [userscript installer](https://github.com/Sl0oth/tetris-bot/raw/refs/heads/main/tetris-bot.user.js) and select **Install** or **Update**.
3. Open or reload [TETR.IO](https://tetr.io). Drag the **Humanness** slider in the bottom-left corner, then start Zen mode or a private custom room where everyone knows a bot is playing.
4. Press **F8** to turn the bot on or off. You can also click the badge in the bottom-left corner.

If you've changed TETR.IO's default controls, press **F9** and press your own key for each action when asked (including rotate 180 and soft drop). The keys are saved in your browser.

Drag **Speed** on the bottom-left BOT panel to change the pace during a game. New profiles start at **2 pieces per second**. The slider runs from 0.25 to 20 in quarter-piece steps, with **Unlimited** at the far right. Each browser profile remembers its own cap. **F10** focuses the slider, the arrow keys adjust it, and **Escape** returns focus to the game. Search and input time can reduce the actual rate. Gravity continues while the bot waits.

Drag **Humanness** all the way left to **Instant** for 0% human. Drag right to space out movements and allow second guesses. Your browser remembers the setting. The separate **Speed** cap still applies at every setting. Select **Unlimited** and **Instant** for the fastest play. Above 0% human, after two consecutive hard drops the bot uses Down and waits for the game's lock delay. Instant always hard drops.

Recommended TETR.IO settings:
- **Config → Handling → SDF: ∞.** Tucks and spins need instant soft drop. If soft drop is slow, the bot turns them off by itself and says so on its badge.
- **Video:** board bounciness and damage shakiness all the way down, action text off. The bot copes with them, but steady visuals mean fewer re-reads.

## How it works

- **Screen reading:** the bot looks for the 10-by-20 playfield and checks its five-piece preview. When the board has no visible edge, it estimates the grid position and cell size from the spacing of five recognizable preview silhouettes. It identifies tetrominoes by shape, with a default-color fallback for small previews, and samples the field background to read the stack. This relies on visible pieces and the standard right-hand preview layout.
- **Moves:** a BFS over every pose a piece can reach with TETR.IO's SRS+ kicks (left/right, CW/CCW/180, soft drop), so it can tuck and spin. Each move uses the shortest key sequence.
- **Search:** a beam search over the current piece, the full queue and hold (6 pieces deep). It scores positions on holes, surface bumpiness, shafts outside the well, Tetris readiness and height. Clearing 1 to 3 lines is heavily penalised. The two exceptions are digging out holes and avoiding a top-out.
- **Staying in sync:** it plays from its own copy of the board. That copy gets corrected whenever the screen shows a different board in three reads in a row (this filters out animations). If it loses track, it watches the screen until it finds the falling piece. It never presses keys blindly. Keys go out with one event-loop turn between them. Sending them faster gets inputs dropped.

## Development

| File | Purpose |
| --- | --- |
| `tetris-bot.user.js` | Install this file in Tampermonkey to play TETR.IO Zen or private rooms. It reads the board from the screen, sends key presses, and adds the Humanness slider and speed cap to the BOT panel. |
| `sim.js` | Offline simulator that runs the bot's own search on random 7-bag games: `node sim.js [pieces] [seeds] [jsonOverrides]`. It plays Instant's Tetris-only search; set `PC=1` to add the perfect-clear search. Set `NOISE=0.03` to misplace 3% of moves, or `MESSY=8` to start on 8 rows of junk. |
| `devrun.py` | Injects the script into a Brave/Chrome started with `--remote-debugging-port=9222`, the same way Tampermonkey would, then reloads tetr.io |
| `hotreload.py` | Re-runs the script in the open page without reloading it |
| `cdp.py` | Takes screenshots, runs JS, clicks and presses keys in the debug browser |
| `winsize.py` | Resizes the debug browser window |

The Python helpers need `pip install playwright`.

For reproducible strategy comparisons, save a copy of the prior Node-compatible userscript as a `.cjs` file. Run `node versus.js --benchmark previous-bot.cjs 10 57401` for ten consecutive seeds starting at 57401. Both versions receive the same piece stream per round. Each result includes pieces placed, net attack sent, perfect clears, top-outs and the running match record.

To check live speed changes without taking desktop focus, run the rendered-board test in headless Brave:

```powershell
py tests/live_duel.py --brave "C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe" --fixture
```

This checks saved slider settings, times both hard and natural locks on a local canvas, and verifies that the bot reads the advancing queue. For real private matches on Windows, close the two dedicated game windows and run the following with their existing signed-in profiles:

```powershell
py tests/windows_duel.py --brave "C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe" --rounds 3
```

The runner opens regular Brave on a separate Windows desktop, sets both players to 2 PPS, and closes those sessions when the series ends. It prints the path to the match log. Supply `--opponent-script previous.user.js` to put an earlier userscript in seat one. The desktop you are using keeps its input focus.

For a simple garbage stress test, run `GARBAGE_EVERY=20 GARBAGE_ROWS=2 node sim.js 500 3`. It adds rows with a shared random gap on a schedule; it does not model attack cancellation or multiplayer rules. The screen reader recognizes solid gray garbage in the default skin and resynchronizes after the stack rises. When it recognizes red incoming garbage in the framed versus meter, the search relaxes its penalty on doubles and triples. Other meter colors and precise attack timing are not modeled. A two-player private-room test verified sending and receiving garbage, including a short run after four incoming rows; longer matches, other skins, and different room layouts have not been qualified. Keep the game tab in the foreground, since background rendering and timers can disrupt screen reading and inputs.

## Fair play

Use the local duel for development and friend matches. Online bot accounts require approval from TETR.IO. [TETR.IO support](https://tetr.io/about/support/)
