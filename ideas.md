# Ideas / backlog

Saved 2026-12-03. Not started. Plan each one before building it.

## Multiplayer readiness (blockers come first)
- **Read garbage rows.** Garbage is grey, and `readBoard` only counts saturated colours, so it reads garbage as empty. `plausible()` then rejects the board and the bot plays blind. Needs a grey-cell class that doesn't clash with ghost detection (`cellGrey`).
- **Garbage in the simulator.** Add rising rows with one-cell gaps on a schedule, so versus play can be tested offline.
- **Versus strategy.** The burn penalty (-3000) assumes nothing is coming in. With garbage on the way, clearing lines early to cancel it is often right. Read the incoming-garbage meter.
- DONE: **Soft drop, tucks and spins** (SRS+ BFS). T-spins only happen by chance; building T-spin setups on purpose belongs to versus strategy.

## Play quality
- **All clears (perfect clears).** Look for a PC in the search, mostly early in the game and on low boards.
- DONE: **Better recovery after misdrops.** With 3% noise the sim now has 0 top-outs (an overhang cost plus tucks).

## Speed
- DONE: ~8.4 PPS live (was ~3.4). Next win: the 46 ms board re-check (see PLAN.md step B).
- Add a configurable PPS cap. It's standard for bots and for fair custom-room bot matches. NOT for disguising the bot as a human: no fake human-like timing or misdrops.

## Multiplayer rules (decided 2026-12-03)
- Test garbage handling in Zen's own garbage/cheese modes and in the simulator. Not in public lobbies.
- Bots only belong where the other players know it's a bot (custom rooms or an official bot account). TETR.IO bans bots in Quick Play and Tetra League.
