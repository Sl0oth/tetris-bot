"""Dev runner: inject tetris-bot.user.js into the debug Brave like Tampermonkey
would (document-start), reload tetr.io, and stay attached so the init script
remains registered. Run in the background; kill it to stop.

  py devrun.py [seconds]
"""
import sys, time, pathlib
from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).parent
secs = float(sys.argv[1]) if len(sys.argv) > 1 else 3600

with sync_playwright() as pw:
    browser = pw.chromium.connect_over_cdp("http://127.0.0.1:9222")
    page = next(p for c in browser.contexts for p in c.pages if "tetr.io" in p.url)
    page.add_init_script(path=str(HERE / "tetris-bot.user.js"))
    page.on("console", lambda m: print("[page]", m.text, flush=True) if "[bot]" in m.text else None)
    page.reload(wait_until="domcontentloaded")
    print("injected + reloaded", flush=True)
    end = time.time() + secs
    while time.time() < end:
        page.wait_for_timeout(1000)
