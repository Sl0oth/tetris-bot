"""Stop the running bot in the page and re-evaluate tetris-bot.user.js in place
(no page reload, so the game keeps running). Dev only."""
import pathlib
from playwright.sync_api import sync_playwright

src = (pathlib.Path(__file__).parent / "tetris-bot.user.js").read_text(encoding="utf-8")
with sync_playwright() as pw:
    browser = pw.chromium.connect_over_cdp("http://127.0.0.1:9222")
    page = next(p for c in browser.contexts for p in c.pages if "tetr.io" in p.url)
    page.evaluate("""() => {
      if (window.__tbot) window.__tbot.state.on = false;
      document.querySelectorAll('div[title^="Click or press"]').forEach(d => d.remove());
    }""")
    page.wait_for_timeout(300)
    page.evaluate(src)
    print("reloaded")
