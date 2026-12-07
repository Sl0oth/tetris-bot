# tetris-bot

A bot for [TETR.IO](https://tetr.io), packaged as a Tampermonkey userscript. It reads the game straight off the screen and plays with simulated key presses. It never touches the game's code or its network traffic.

Install just [tetris-bot.user.js](tetris-bot.user.js) in Tampermonkey. The bot runs in the game tab without a launcher, second account, Python or Node.js. [Setup instructions](#userscript-install).

## What this project is for

This section is the brief for anyone working on the bot, human or AI. It records what the owner wants, in their terms, so changes can be checked against it.

### Where it plays

- Use Zen for solo practice. The local arena is available separately for offline strategy tests.
- **Not public matchmaking.** TETR.IO bans bots in QUICK PLAY and TETRA LEAGUE, and an account caught there gets banned. Nintendo's Tetris 99 runs on the Switch, where a browser script cannot run.

### The Humanness slider is a skill slider

The slider runs from **0% human** (Instant, far left) to **100% human** (far right). It sets how well the bot plays, how fast it plays, and how human it looks. Levels between the anchors below blend smoothly.

| Humanness | Plays like | Speed | Hard drops | Deliberate mistakes | Thinking | Clears it goes for |
| --- | --- | --- | --- | --- | --- | --- |
| **0%** | Perfect play | Full speed (only the Speed cap limits it) | Every piece | None, ever | 6 pieces ahead, beam of 40 | Tetrises, back-to-back, sure perfect clears, early attacks that cancel garbage |
| **10%** | Good player (TETR.IO S to SS rank) | 0.5 s/piece, about 2 pieces/s | Every piece | None | 6 ahead, beam 40, rare second guesses | Same as 0%, including perfect clears ("all clears") |
| **50%** | Decent player (around B rank) | 1.1 s/piece | About 15% of pieces | A hole about every 25 pieces | 3 ahead, beam 12, some second guesses | Doubles routinely, triples sometimes, a Tetris when an I arrives |
| **90%** | Bad player | 2.5 s/piece | None | A hole about every 10 pieces | Current piece only, frequent second guesses | Doubles, triples and Tetrises when they fall into place; it may top out |
| **100%** | Very bad player | 3 s/piece | None | A hole about every 8 pieces | Current piece only | Same as 90% |

The speeds come from TETR.IO Tetra League averages (pieces per second by rank: D 0.71, B 1.06, S 1.60, SS 1.97, X+ 3.32).

Rules that must hold at every level:

- **0% has no built-in errors.** No deliberate holes, no pauses, no second guesses, no slow locks, no thinking time. Anything human-looking starts at 1%.
- **Multi-line clears at every human level.** Doubles always, triples sometimes, a Tetris whenever one is available. Singles only to dig out a hole or to survive.
- **"Slow" means slow.** At 50% the bot should look like a decent, unhurried player who rarely hard drops. At 90% it should look like a beginner: very slow, never hard dropping, making mistakes.
- **The Speed slider is separate.** It caps pieces per second at every level; set it to Unlimited for full speed at 0%.

### Versus goals

- **Be unstoppable under garbage.** Clear incoming garbage, cancel it by attacking, keep the stack low, and survive crowded free-for-alls.
- **Send as much attack as possible.** TETR.IO rewards back-to-back difficult clears (+1 line each), Surge (lines stored from a 4-streak, released when the streak breaks), combos (x1.25 per hit) and perfect clears.
- **Beat the friend's bot.** It is described as outstanding. The way to beat it is measured improvements: every strategy change gets benchmarked head to head (see below) and is kept only if it wins.

### Reading the screen reliably

Play quality depends on reading TETR.IO correctly in real games, not only on test boards. The reader must ignore the ghost piece, background art above the board (bright skies, trees, lightning), line-clear particles and fading rows. An error here makes even perfect play look broken.

## Status of the skill-slider-testing branch

### Done

- **Instant fixed.** It had leftover human behavior (a slow soft lock every third piece) and a perfect-clear hunt that broke Tetris stacking.
- **Screen reading fixed for live TETR.IO.** The themed-board reader (commit 37f0336) treated anything that was not the board colour as a block, so it read the ghost as stack, background trees as the falling piece, and particles as blocks. The default-skin reader is back, plus two guards: above the board a piece is trusted only at its spawn position, and after a line clear the board must hold still for three reads. Live Zen at Instant afterwards: 150 pieces in 31 s (4.8 pieces/s), 15 Tetrises, no other clears, no misreads.
- **Skill slider** with the levels in the table above, in the TETR.IO panel and on the solo practice page.
- **Multi-line clears** at every human level, instead of grabbing every single.
- **TETR.IO attack rules in the local referee** (`versus.js`): base attack, +1 per back-to-back clear, Surge, combo multiplier rounded down, perfect clear 5 lines.
- **Garbage defense.** Incoming garbage counts toward the stack height, and the bot starts digging and burning lines at height 9 instead of 12.
- **Head-to-head benchmark** (`bench.js`), including a battle-royale mode with extra garbage from "other players".

### Benchmarks

All results are from `bench.js`: both bots get the same pieces, one placement each per turn, under the referee's TETR.IO rules, for up to 150 pieces. A top-out loses; otherwise more garbage sent wins.

| Matchup | Mode | Games | Result |
| --- | --- | --- | --- |
| Digging at 9 + counting incoming garbage, vs the previous bot | Battle royale (1-4 extra rows every 6 pieces) | 16 | **9 wins, 6 losses, 1 draw.** Top-outs 7 vs 10, attack/piece 0.180 vs 0.168. Kept. |
| Counting incoming garbage alone, vs the previous bot | Battle royale | 16 | 1 win, 1 loss, 14 draws. No effect on its own. |
| T-spin double slot reward + garbage, vs the previous bot | Battle royale | 16 | 3 wins, 4 losses, 9 draws. No gain; left off (`w.tslot: 0`). |
| Tetris-only (the old Instant), vs perfect-clear style (0% now) | 1v1 | 16 | 8 wins each. Perfect-clear style: attack/piece 0.322 vs 0.291, top-outs 2 vs 4. A small edge, so 0% uses it. |
| Flexible well + T-spin double slots (`flexWell`, `tslot [100,300,700]`), vs 4dab921 | 1v1 | 32 | **31 wins, 1 loss.** Attack/piece 0.479 vs 0.322, top-outs 1 vs 19, TSDs 180 vs 8. Kept. |
| Same | Battle royale (every 6 pieces) | 32 | **30 wins, 2 losses.** Attack/piece 0.393 vs 0.213, top-outs 2 vs 30. Kept. |
| Attack-based scoring (B2B, Surge, combos, cancel, danger), vs the T-spin version | 1v1 / royale 6 / royale 4 | 48 each | **28-18, 31-17, 29-17.** Fewer top-outs in every mode (1v1: 3 vs 14). Kept. |
| Same, vs 4dab921 | 1v1 / royale 6 / royale 4 | 48 each | **45-3, 48-0, 47-1.** Attack/piece 0.491 vs 0.336 (1v1). |
| Current bot vs the previous bot | 1v1 | 16 | 16 draws with identical moves. In a mirror match the attacks cancel, garbage never builds, and the garbage settings never trigger: no regression, no gain. |

Earlier runs had a harness bug (a win for the first player counted as "still playing"), so those results were discarded. The numbers above are from the fixed harness. Sixteen games is a small sample; a 9-6 result is encouraging, not proof.

### Not done yet

- **T-spin play, part 2.** Perfect play builds T-spin doubles and scores every clear by the attack it sends (back-to-back, Surge, combos, cancelling). See PLAN.md and STRATEGY.md. Not yet: T-spin triple slots, and the FFA targeting modes.
- **Speed.** Live play at Instant reaches about 5 pieces/s. Most lost time is a resync after every Tetris while the clear animation plays. Turning TETR.IO particles down helps; reading through the animation would help more.
- **The friend's bot.** If it can be shared as a module, play it in the local arena (`start-local.ps1 -Opponent friend-bot.cjs`) to measure instead of guessing.
- **Live checks at 10%, 50% and 90%.** Only 0% has been watched in live TETR.IO on this branch. The solo page shows all four levels working.
- **Surge timing.** The bot keeps back-to-back as long as it can but never breaks a streak on purpose to release Surge at a good moment.

## Testing this branch in TETR.IO

Use the [single-script installation](#userscript-install) for normal play. For development only, you can also load the script into a separate debug browser.

```powershell
& "$env:LOCALAPPDATA\BraveSoftware\Brave-Browser\Application\brave.exe" --user-data-dir="$PWD\brave-bot-profile" --remote-debugging-port=9222 https://tetr.io/
```

```powershell
py devrun.py 7200
```

`devrun.py` injects the userscript at page start, reloads TETR.IO, and keeps it injected across reloads for the given number of seconds. `cdp.py eval "window.__tbot.state"` prints the bot's counters (pieces, Tetrises, misreads, resyncs).

In TETR.IO, set **Config → Handling → SDF** to the maximum (tucks and T-spins need it) and turn particles down in the video settings.

Also check these TETR.IO settings: **Config → Video → render at a low resolution** must be off (otherwise the board is too small for the screen reader to find). In Zen's settings panel, use **kick table SRS+**, **leveling off** and **garbage off**. The bot plans with SRS+ kicks and assumes the piece doesn't fall while it is pressing keys.

To rerun the benchmarks, save the previous version and play the current one against it:

```powershell
git show main:tetris-bot.user.js > previous.cjs
```

```powershell
node bench.js tetris-bot.user.js previous.cjs 16 150 1 6
```

The last argument adds battle-royale garbage every 6 pieces; use 0 for plain 1v1.

## Solo practice

Open [solo practice](solo.html) in Brave. The **Humanness** slider defaults to Human on the right, about three seconds per piece. Watch the approach, pause, turn and final drop. Some pieces line up in a provisional lane near the stack before changing columns. The left end runs at full speed. **Play myself (F8)** hands you the current piece and shows your average placement time. Press F8 again to return control to the bot.

The solo board and TETR.IO panel share the same **Humanness** scale, the skill slider described above.

### Optional local practice

Run `.\start-local.ps1` for an offline duel. **SirStacksALot** plays the current search with a perfect-clear bonus. **BinChicken** plays the same search with that bonus disabled. Both have visible BOT labels in the practice arena.

Each bot gets the same seeded seven-bag sequence and one placement per turn. Attacks follow TETR.IO's multiplayer rules: singles, doubles, triples and quads send 0, 1, 2 and 4 rows; T-spin singles, doubles and triples send 2, 4 and 6; each back-to-back Tetris or T-spin adds 1; a back-to-back streak of 4 or more stores that many rows as Surge, released when the streak breaks; combos multiply the attack by 1 + 0.25 per hit, rounded down; a perfect clear adds 5. Each attack cancels pending garbage first, then simultaneous attacks cancel each other. Remaining garbage reaches the opponent on their next lock. The local rules omit gravity. A top-out ends the round. After 100 placements each, net garbage sent decides the winner, with ties scored as draws. The next round starts automatically after four seconds.

Close both match windows to stop the server after 15 seconds. To play a friend's strategy, close the running match, wait for it to stop, then run:

```powershell
.\start-local.ps1 -Opponent .\friend-bot.cjs
```

Supply a trusted local CommonJS module that exports a synchronous function. It receives `{ board, cur, hold, queue, incoming, moves }` and returns the integer index of its chosen legal move. The board has 20 rows from top to bottom, with 0 for empty, a piece letter for a block and G for garbage. Each move includes its resulting 0/1 board, cleared line count, spin, piece, rotation, position and hold decision. For example, this simple opponent chooses the first placement with the highest immediate line count:

```js
module.exports = ({ moves }) => moves.reduce((best, move, index) =>
  move.lines > moves[best].lines ? index : best, 0);
```

## Userscript install

1. Install [Tampermonkey](https://www.tampermonkey.net/). In Brave or Chrome, enable **Allow User Scripts** in the extension details.
2. In Tampermonkey **Dashboard → Settings**, set **Config mode** to **Advanced**. Choose **UserScripts API Dynamic** for **Content Script API** and save. The bot needs to run before the game creates its canvas.
3. Download [tetris-bot.user.js](tetris-bot.user.js) from this branch. In **Dashboard → Utilities → Import from file**, select that file and click **Install**. If upgrading from 1.9.18, disable the old entry first because the script name changed. Keep only one copy enabled.
4. Reload [TETR.IO](https://tetr.io), open Zen and press **F8** to start or stop. You can also click the bottom-left badge.

If you've changed TETR.IO's default controls, press **F9** and press your own key for each action when asked (including rotate 180 and soft drop). The keys are saved in your browser.

Drag **Speed** on the bottom-left BOT panel to change the pace during a game. New profiles start at **2 pieces per second**. The slider runs from 0.25 to 20 in quarter-piece steps, with **Unlimited** at the far right. Each browser profile remembers its own cap. **F10** focuses the slider, the arrow keys adjust it, and **Escape** returns focus to the game. Search and input time can reduce the actual rate. Gravity continues while the bot waits.

Open **Settings** to adjust three percentages from 0 to 100. Each slider overrides Humanness independently. Choose **Auto** beside a slider to restore the original behavior. Your browser saves the settings.

- **Hard drop** sets the chance of finishing a placement with a hard drop. At 100%, the bot drops as soon as the piece is lined up at any Humanness. Movement and the Speed cap still apply. At 0%, the piece settles using the game’s lock delay.
- **T-spin** sets the chance of taking a reachable line-clearing T-spin, including one available through Hold. At 0%, the bot avoids spins whenever another legal move exists.
- **Mistake** sets the chance of deliberately covering one empty cell on a low stack with no incoming garbage. A selected T-spin takes priority. At 0%, the bot skips intentional mistakes. Ordinary planning errors can still happen.

Drag **Humanness** all the way left to **Instant** for 0% human (perfect play). Drag right for weaker, slower, more human play, as in the skill table above. Your browser remembers the setting. The separate **Speed** cap still applies at every setting. Select **Unlimited** and **Instant** for the fastest play. With Hard drop on **Auto**, every planned placement at **0–10% Humanness** ends with a hard drop. Tucks and spins can still use Down to reach the slot before the final move. Above 10%, some pieces can lock naturally. The Speed cap still applies.

Open **Settings** in the BOT panel for **Auto-restart Quick Play**. When enabled on the Quick Play screen, the bot clicks **Start**, then **Again** after each round. By default it picks a fresh delay of 1–60 seconds for each match. The menu also offers fixed delays. Uncheck the setting to finish the current round without starting another, or press **F8** to stop the bot and auto-restart together.

For ranked duels, enable **Auto-restart 1v1** in the same menu. It advances past the Tetra League results screen and clicks **Enter Matchmaking** after the selected restart delay. Turn it off before the countdown ends to stop queuing for new matches. The two modes have separate toggles.

Above 0% Humanness, movement and rotation timing varies by up to 5%, and the target time before dropping varies by up to 4%. On a low stack with no holes or incoming garbage, the planner occasionally considers a nearly equal placement.

Recommended TETR.IO settings:
- **Config → Handling → SDF: ∞.** Tucks and spins need instant soft drop. If soft drop is slow, the bot turns them off by itself and says so on its badge.
- **Video:** board bounciness and damage shakiness all the way down, action text off. The bot copes with them, but steady visuals mean fewer re-reads.

## How it works

- **Screen reading:** it finds the board on the WebGL canvas, then reads the stack, the falling piece, the hold box and the 5-piece queue by colour. The ghost piece is dark inside, so it never counts as stack. Above the board the background art shows through, so a piece there is only trusted at its spawn position. After a line clear it waits for the board to hold still before reading it.
- **Moves:** a BFS over every pose a piece can reach with TETR.IO's SRS+ kicks (left/right, CW/CCW/180, soft drop), so it can tuck and spin. Each move uses the shortest key sequence.
- **Search:** a beam search over the current piece, the full queue and hold (6 pieces deep at 0% and 10%, shallower at weaker levels). It scores positions on holes, surface bumpiness, shafts outside the well, Tetris readiness and height. At 0% and 10% it plays for Tetrises, back-to-back and sure perfect clears, values earlier attacks more, and clears 1 to 3 lines only to dig out holes, cancel incoming garbage, or when the stack (counting incoming garbage) reaches 9 rows. Weaker levels value doubles and triples as real clears.
- **Staying in sync:** it plays from its own copy of the board. That copy gets corrected whenever the screen shows a different board in three reads in a row (this filters out animations). If it loses track, it watches the screen until it finds the falling piece. It never presses keys blindly. Keys go out with one event-loop turn between them. Sending them faster gets inputs dropped.

## Development

| File | Purpose |
| --- | --- |
| `tetris-bot.user.js` | Install this file in Tampermonkey to play TETR.IO Zen. It reads the board from the screen, sends key presses, and adds the Humanness slider and speed cap to the BOT panel. |
| `bench.js` | Head-to-head of two bot versions under the referee's TETR.IO rules: `node bench.js botA.js botB.js [rounds] [pieces] [firstSeed] [royale]`. Same pieces for both; set `royale` to N to add 1-4 rows of extra garbage to both every N pieces. |
| `sim.js` | Offline simulator that runs the bot's own search on random 7-bag games: `node sim.js [pieces] [seeds] [jsonOverrides]`. It plays the Tetris-only search; set `PC=1` to use perfect play's search with perfect clears. Set `NOISE=0.03` to misplace 3% of moves, or `MESSY=8` to start on 8 rows of junk. |
| `devrun.py` | Injects the script into a Brave/Chrome started with `--remote-debugging-port=9222`, the same way Tampermonkey would, then reloads tetr.io |
| `hotreload.py` | Re-runs the script in the open page without reloading it |
| `cdp.py` | Takes screenshots, runs JS, clicks and presses keys in the debug browser |
| `winsize.py` | Resizes the debug browser window |

The Python helpers need `pip install playwright`.

For reproducible strategy comparisons, save a copy of the prior Node-compatible userscript as a `.cjs` file. Run `node versus.js --benchmark previous-bot.cjs 10 57401` for ten consecutive seeds starting at 57401. Both versions receive the same piece stream per round. Each result includes pieces placed, net attack sent, perfect clears, top-outs and the running match record.

To check live speed changes without taking desktop focus, run the rendered-board test in headless Brave:

```powershell
py tests/solo_board.py --brave "C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe"
```

This checks saved slider settings, times both hard and natural locks on a local canvas, and verifies that the bot reads the advancing queue.

For a simple garbage stress test, run `GARBAGE_EVERY=20 GARBAGE_ROWS=2 node sim.js 500 3`. It adds rows with a shared random gap on a schedule; it does not model attack cancellation or multiplayer rules. The screen reader recognizes solid gray garbage in the default skin and resynchronizes after the stack rises. When it recognizes red incoming garbage in the framed versus meter, the search relaxes its penalty on doubles and triples. Other meter colors and precise attack timing are not modeled. Keep the game tab in the foreground, since background rendering and timers can disrupt screen reading and inputs.

## Fair play

Use the local duel for development and friend matches. Online bot accounts require approval from TETR.IO. [TETR.IO support](https://tetr.io/about/support/)
