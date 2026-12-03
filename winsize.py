"""Resize/maximize the debug Brave window.  py winsize.py max | py winsize.py W H"""
import sys
from playwright.sync_api import sync_playwright

with sync_playwright() as pw:
    browser = pw.chromium.connect_over_cdp("http://127.0.0.1:9222")
    page = next(p for c in browser.contexts for p in c.pages if "tetr.io" in p.url)
    s = page.context.new_cdp_session(page)
    wid = s.send("Browser.getWindowForTarget")["windowId"]
    if sys.argv[1] == "max":
        s.send("Browser.setWindowBounds", {"windowId": wid, "bounds": {"windowState": "normal"}})
        s.send("Browser.setWindowBounds", {"windowId": wid, "bounds": {"windowState": "maximized"}})
    else:
        s.send("Browser.setWindowBounds", {"windowId": wid, "bounds": {"windowState": "normal", "width": int(sys.argv[1]), "height": int(sys.argv[2])}})
    page.wait_for_timeout(800)
    print(page.evaluate("[innerWidth, innerHeight, devicePixelRatio, document.getElementById('pixi') && document.getElementById('pixi').width]"))
