# TETR.IO Bot · Fast 1.9.13.1

The [fast userscript](./tetris-bot.user.js) adds the hard-drop fix to [the original 1.9.13](https://github.com/Sl0oth/tetris-bot/blob/e9d7c725df623268187e942b4f9e2dbd6af33f2c/tetris-bot.user.js). It keeps the earlier input timing and skips the later pauses and corrections.

For the newer input timing, expanded board detection and automatic recovery after lag, use [main](https://github.com/Sl0oth/tetris-bot/tree/main).

**Switching versions?** Disable **TETR.IO Bot** in Tampermonkey first. The fast version appears as **TETR.IO Zen and Private Room Bot**. Keep only one enabled and reload the game after switching.

## Install

1. Install [Tampermonkey](https://www.tampermonkey.net/). In Brave or Chrome, open the extension details and enable **Allow User Scripts**.
2. Open **Tampermonkey → Dashboard → Settings**. Set **Config mode** to **Advanced**, choose **UserScripts API Dynamic** under **Content Script API**, then save. This lets the script start before the game creates its canvas.
3. Open [tetris-bot.user.js](./tetris-bot.user.js) and click **Download raw file**. In **Dashboard → Utilities → Import from file**, select the downloaded file and click **Install**.
4. Reload [TETR.IO](https://tetr.io), open **Zen** and press **F8** to start. Press **F8** again to stop.

## Controls

| Control | What it does |
| --- | --- |
| **F8** or the bottom-left badge | Start or stop the bot. Stopping also turns off auto-restart. |
| **F9** | Map your game keys, including 180° rotation and soft drop. Press Escape to cancel setup. |
| **Humanness** | Move left for faster, stronger play or right for slower play with more pauses and mistakes. |
| **Speed** | Cap the pace from 0.25 to 20 pieces per second, or select Unlimited. The default cap is 2. |
| **F10** | Focus the Speed slider. Use the arrow keys to adjust it and Escape to return to the game. |

At **0–10% Humanness**, every planned placement ends with a hard drop. Tucks and spins can still use Down to reach the slot before the final move. Above 10%, some pieces can lock naturally. The Speed cap still applies.

The browser remembers your keys and slider settings. For Zen, leave both auto-restart options off.

## Board setup

- Set **Config → Handling → SDF** to **∞** for tucks and T-spins.
- Turn off low-resolution rendering. Reduce board bounciness, damage shakiness and particles if the bot loses track of the board.
- Keep the game tab visible. If the controls disappear in canvas fullscreen, return to windowed play.

Use the bot for solo practice. Avoid public matchmaking and follow [TETR.IO’s rules](https://tetr.io/about/support/).

## Development

The [dev branch](https://github.com/Sl0oth/tetris-bot/tree/dev) contains the offline practice board, tests, simulators, benchmarks and development notes.
