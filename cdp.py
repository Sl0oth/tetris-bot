"""Tiny helper: attach to the debug Brave (port 9222) and do one thing.

Usage:
  py cdp.py shot out.png          # screenshot the tetr.io tab
  py cdp.py eval "js expression"  # evaluate JS, print result
  py cdp.py click X Y             # mouse click at viewport coords
  py cdp.py key KeyName           # press a key (Playwright key name)
"""
import sys, json
from playwright.sync_api import sync_playwright


def tetrio_page(browser):
    for ctx in browser.contexts:
        for p in ctx.pages:
            if "tetr.io" in p.url:
                return p
    raise SystemExit("no tetr.io tab found")


def main():
    cmd, *args = sys.argv[1:]
    with sync_playwright() as pw:
        browser = pw.chromium.connect_over_cdp("http://127.0.0.1:9222")
        page = tetrio_page(browser)
        if cmd == "shot":
            page.screenshot(path=args[0])
            print("viewport", page.viewport_size or page.evaluate("[innerWidth, innerHeight]"))
        elif cmd == "eval":
            print(json.dumps(page.evaluate(args[0]), indent=1, default=str)[:20000])
        elif cmd == "click":
            page.mouse.click(float(args[0]), float(args[1]))
        elif cmd == "key":
            page.keyboard.press(args[0])
        # don't close the browser: we only attached
        browser.close = lambda: None


if __name__ == "__main__":
    main()
