# Plan: tucks/spins → speed → all clears

Order set 2026-12-03: ideas #2, #5 and #4 first. Garbage reading (#1) and versus strategy (#3) come after.
Verify every step with `node sim.js`. Browser testing waits until Brave is reachable (Claude extension, or `--remote-debugging-port=9222`).

## Step A: real move generation (idea #2): DONE 2026-12-03
- Live run: 138 pcs / 40 s (3.4 PPS), 13 quads, 0 burns, 4 resyncs, with tucks auto-disabled (SDF not maxed in the debug profile).
- Fixed live: the B2B badge over column 0 caused failed reads (stripped now); a slow soft drop now hard-drops and turns tucks off.
- Replace `placementsB` (spawn → rotate → shift → hard drop) with a BFS over (x, y, rot) from spawn.
  Inputs: left, right, cw, ccw, 180, soft drop (instant: SDF must be set to ∞). Each piece is locked by a hard drop from any state it reaches.
- Kicks are SRS+ as TETR.IO uses them, taken from @haelp/teto `engine/utils/kicks/data` (y-down, so `by += dy`).
  JLSTZ 90° and 180° tables; the I piece has its own 90° and 180° tables.
- Each placement keeps its shortest key path, so the inputs are finesse-optimal for free.
- Track T-spins: the last input was a rotation and 3 of the T's 4 corners are filled. Score them like clears, with a T-spin bonus.
- Cost: BFS at every search level may be too slow. Measure it. If it is, make the BFS cheaper (only explore below the surface) or use BFS for the first N levels only (`CFG.tuckDepth`).
- `perform()` replays the path. New keys: `soft` (ArrowDown) and `flip` (180, KeyA), both added to F9 setup.
- Sim: replays the same placement list, so nothing new is needed there; just report T-spin counts.

## Step B: speed (idea #5): DONE 2026-12-03
- Live: 251 pcs / 30 s (~8.4 PPS), 25 quads, 0 burns, 0 mismatches, 0 resyncs. Turn = read 46 + search 16 + keys 40 + wait 13 ms.
- Works: 0 ms hold/gap (setTimeout(0) between key events), reading only the board region, nearest-first board tracking.
- Does NOT work (misdrops): sending a move's keys in one task, or busy-waiting between them; non-blocking board verification (adopts stale/phantom reads).
- Left: `read` is 46 ms because of the blocking 2×50 ms re-check on any disagreement. Making it cheaper safely is the next speed win.
- Shortest key paths (from A) and the 180 key mean fewer inputs.
- `grabFrame` reads only the board region (board + hold + queue + a margin for shake), not the whole canvas. A full readback is the biggest cost per frame.
- Make key timings configurable, then shorten them in the browser until inputs start getting eaten. This needs a browser test.

## Step C: all clears (idea #4)
- A bonus in `lineValueB` when a clear leaves the board empty.
- Dedicated PC solver: when the board is low (≤ 4 rows) and the visible pieces (cur + hold + queue) can fill
  `h*10 - filled` cells, run an exhaustive DFS with hold, a height limit, and pruning on regions that aren't a multiple of 4. Memoise on (board, hold, idx).
  If it finds a solution, play its first move. Re-solve every turn.
- Sim: count PCs.

## Done when
- The sim on clean, MESSY and NOISE runs is no worse than the baseline: 0 top-outs clean, 100% quads, about 9 ms/move.
- The sim shows tucks or T-spins being used, and PCs happening.
- In the browser (once reachable): Zen run with 0 desyncs, and PPS measured.
