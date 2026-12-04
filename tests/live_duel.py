"""Run a short private TETR.IO self-match in two existing signed-in profiles.

Close the two dedicated game windows before running. Requires Playwright.
    py tests/live_duel.py --brave "C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe"
"""
import argparse
import json
import re
from contextlib import ExitStack
from pathlib import Path
import sys

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
SITE = "https://tetr.io/"


def visible_text(page, value):
    return page.get_by_text(value, exact=True).filter(visible=True).first


def click_game_label(page, value):
    label = visible_text(page, value)
    label.wait_for(timeout=30000)
    # TETR.IO draws the label inside a clickable menu tile.
    tile = label.locator("xpath=ancestor-or-self::*[@data-hit][1]")
    (tile if tile.count() else label).click(timeout=12000)


def capture_failure(page, seat, folder):
    if sys.exc_info()[0] and not page.is_closed():
        print("Diagnostic", seat, page.evaluate("""() => {
          const bot = window.__tbot;
          return bot && { status: bot.state.msg, confirmed: bot.state.perf.n, board: bot.geo,
                          recent: bot.state.trace.slice(-10) };
        }"""), flush=True)
        page.screenshot(path=folder / f"failed-seat-{seat}.png", timeout=5000)


def enter_game(page, url, headed=False):
    # A persistent profile can restore this URL before our init script is in
    # place. A fragment-only navigation wouldn't reload the room or the bot.
    page.goto("about:blank")
    response = page.goto(url, wait_until="domcontentloaded", timeout=60000)
    if not response or not response.ok or "text/html" not in response.headers.get("content-type", ""):
        raise RuntimeError("TETR.IO did not serve the game page to this browser.")
    entry = visible_text(page, "JOIN")
    # Some profiles go directly to the menu or lobby on reload.
    ready = page.locator("#roomid_container:visible").or_(visible_text(page, "MULTIPLAYER")).first
    entry.or_(ready).first.wait_for(timeout=60000)
    if entry.is_visible():
        needs_name = page.locator("#entry_username").is_visible() and not page.locator("#entry_username").input_value()
        if needs_name and not headed:
            raise RuntimeError("This profile needs an existing signed-in account.")
        if not needs_name:
            entry.click()
        if headed and not ready.is_visible():
            print("Waiting for this player's lobby or menu. If Brave asks for sign-in, finish it in the game window.", flush=True)
            ready.wait_for(timeout=300000)


def check_slider(page):
    slider = page.get_by_role("slider", name="Bot speed")
    page.keyboard.press("F10")
    expect(slider).to_be_focused()
    slider.press("Home")
    expect(slider).to_have_attribute("aria-valuetext", "0.25 PPS")
    slider.press("End")
    expect(slider).to_have_attribute("aria-valuetext", "Unlimited")
    slider.press("ArrowLeft")
    expect(slider).to_have_attribute("aria-valuetext", "20 PPS")
    slider.press("Escape")
    expect(slider).not_to_be_focused()
    page.reload(wait_until="domcontentloaded")
    expect(slider).to_have_attribute("aria-valuetext", "20 PPS")


def set_speed(page, pps):
    slider = page.get_by_role("slider", name="Bot speed")
    slider.press("Home")
    if pps:
        for _ in range(round(pps * 4) - 1):
            slider.press("ArrowRight")
    else:
        slider.press("End")
    slider.press("Escape")


def check_humanness_drag(page):
    style = page.get_by_role("slider", name="Humanness")
    page.add_style_tag(content="input[type=range] { display:none !important }")
    page.locator("#tbot-controls").evaluate("el => el.remove()")
    for fullscreen in (False, True):
        if fullscreen:
            page.locator("canvas").evaluate("el => el.requestFullscreen()")
        expect(style).to_be_visible()
        box = style.bounding_box()
        x = box["x"] + 8
        y = box["y"] + box["height"] / 2
        page.mouse.move(x, y)
        page.mouse.down()
        page.mouse.move(box["x"] + box["width"] * .7, y, steps=12)
        page.mouse.up()
        value = int(style.input_value())
        assert 65 <= value <= 75, value
        assert page.evaluate("window.__tbot.CFG.botPercent") == 100 - value
        style.press("End")
    page.evaluate("document.exitFullscreen()")
    expect(style).to_be_visible()


def sample(page):
    return page.evaluate("""() => {
      const {state} = window.__tbot;
      return { locks: state.placed, confirmed: state.perf.n, lines: state.lines,
        resyncs: state.resyncs, garbage: state.garbageRows, message: state.msg,
        ...state.dropCounts };
    }""")


def check_solo(browser):
    page = browser.new_page()
    page.goto((ROOT / "solo.html").as_uri())
    slider = page.get_by_role("slider", name="Humanness")
    expect(slider).to_have_attribute("aria-valuetext", "2.00 s/piece")
    page.evaluate("""() => {
      window.times = [];
      window.drawn = new Set();
      const ctx = document.querySelector('canvas').getContext('2d');
      const fill = ctx.fillRect.bind(ctx);
      ctx.fillRect = (x,y,w,h) => {
        if (w === 22 && !['#34433d','#141e1b','#0b1210'].includes(ctx.fillStyle))
          window.drawn.add(x + ',' + y);
        fill(x,y,w,h);
      };
      new MutationObserver(() => window.times.push(performance.now()))
        .observe(document.querySelector('#stats'), {childList:true});
    }""")
    page.wait_for_function("times.length >= 5")
    gaps = page.evaluate("times.slice(1).map((t,i) => t-times[i])")
    assert all(1800 < gap < 2600 for gap in gaps), gaps
    assert page.evaluate("drawn.size") > 24
    for percent in (50, 11):
        slider.evaluate("(el, value) => { el.value = value; el.dispatchEvent(new Event('input')); }", percent)
        expect(page.locator("#strategy")).to_have_text(f"{percent}% human · Mixed clears")
    slider.press("ArrowLeft")
    expect(page.locator("#strategy")).to_have_text("10% human · Tetris focus")
    slider.press("Home")
    expect(page.locator("#strategy")).to_have_text("0% human · Tetris focus")
    expect(slider).to_have_attribute("aria-valuetext", "Full speed")
    page.wait_for_function("times.length >= 14")
    fast = page.evaluate("(times[13] - times[6]) / 7")
    assert fast < min(gaps) / 4, fast
    page.get_by_role("button", name="Play myself (F8)").click()
    page.keyboard.press("ArrowRight")
    page.keyboard.press("ArrowUp")
    page.keyboard.press("Space")
    expect(page.locator("#timing")).to_contain_text("Your pace")
    page.keyboard.press("F8")
    expect(page.locator("#mode")).to_have_text("Play myself (F8)")
    page.reload()
    expect(slider).to_have_attribute("aria-valuetext", "Full speed")
    print("Solo board:", round(sum(gaps)/len(gaps)), "ms/piece on Human,", round(fast),
          "ms/piece on Instant. Manual handoff and saved slider passed.", flush=True)
    page.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--brave", required=True)
    parser.add_argument("--profiles", type=Path, default=ROOT / ".duel")
    parser.add_argument("--headed", action="store_true",
                        help="Use regular Brave windows for the live TETR.IO match.")
    parser.add_argument("--rounds", type=int, default=1, help="Number of private matches at 2 PPS.")
    parser.add_argument("--opponent-script", type=Path, help="Optional userscript for seat one; seat two runs the current build.")
    parser.add_argument("--fixture", action="store_true",
                        help="Exercise the screen reader, game inputs and live slider on a rendered test board.")
    args = parser.parse_args()
    if args.rounds < 1:
        parser.error("--rounds must be positive")
    with sync_playwright() as pw, ExitStack() as stack:
        if args.fixture:
            browser = pw.chromium.launch(executable_path=args.brave, headless=True)
            stack.callback(browser.close)
            check_solo(browser)
            page = browser.new_page()
            page.goto((ROOT / "tests/speed-board.html").as_uri() + "?reader")
            check_slider(page)
            check_humanness_drag(page)
            style = page.get_by_role("slider", name="Humanness")
            expect(style).to_have_attribute("aria-valuetext", "100% human · Mixed clears · 2.00 s/piece")
            set_speed(page, 0)
            page.keyboard.press("F8")
            page.wait_for_function("window.lockTimes.length >= 3")
            human_gaps = page.evaluate("lockTimes.slice(1).map((t,i) => t-lockTimes[i])")
            assert all(1900 <= gap < 3000 for gap in human_gaps), human_gaps
            style.press("Home")
            expect(style).to_have_attribute("aria-valuetext", "0% human · Tetris focus · Full speed")
            assert page.evaluate("window.__tbot.CFG.botPercent") == 100
            start = page.evaluate("lockTimes.length")
            page.wait_for_function("n => lockTimes.length >= n + 6", arg=start)
            instant_gaps = page.evaluate("n => lockTimes[n+5] - lockTimes[n+1]", start)
            assert instant_gaps / 4 < min(human_gaps) / 2
            assert sample(page)["reconsidered"] == 0
            page.keyboard.press("F8")
            page.reload()
            expect(style).to_have_attribute("aria-valuetext", "0% human · Tetris focus · Full speed")
            style.press("ArrowRight")
            expect(style).to_have_attribute("aria-valuetext", "1% human · Tetris focus · 0.02 s/piece")
            style.press("Escape")
            expect(style).not_to_be_focused()
            print("TETR.IO panel on rendered board:", human_gaps, "ms between Human locks,",
                  round(instant_gaps / 4), "ms/piece on Instant.", flush=True)
            # Always request hard drops so only the streak cap can force a soft lock.
            page.evaluate("Math.random = () => 0.9")
            set_speed(page, 2)
            page.keyboard.press("F8")
            page.wait_for_function("window.lockTimes.length >= 8")
            times = page.evaluate("window.lockTimes.slice(0, 8)")
            gaps = [b-a for a,b in zip(times, times[1:])]
            assert min(gaps) >= 498, gaps
            kinds = page.evaluate("window.lockKinds.slice(0, 8)")
            assert kinds == ["hard", "hard", "soft"] * 2 + ["hard", "hard"], kinds
            print("2 PPS cap:", round(7000 / (times[-1]-times[0]), 2), "PPS from 8 locks", kinds)
            set_speed(page, 0)
            start = page.evaluate("window.lockTimes.length")
            page.wait_for_function("n => window.lockTimes.length >= n + 12", arg=start)
            times = page.evaluate("n => window.lockTimes.slice(n, n + 12)", start)
            fast_pps = 11000 / (times[-1] - times[0])
            assert fast_pps > 2 and sample(page)["confirmed"] >= 17
            assert sample(page)["reconsidered"] >= 1 and sample(page)["resyncs"] == 0
            page.keyboard.press("F8")
            expect(page.locator("#tbot-controls button")).to_have_attribute("aria-pressed", "false")
            print("Unlimited:", round(fast_pps, 2), "PPS from 12 mixed drops", sample(page))
            page.goto((ROOT / "tests/speed-board.html").as_uri() + "?reader&orange")
            page.keyboard.press("F8")
            page.wait_for_function("window.__tbot.state.placed >= 8", timeout=20000)
            assert page.evaluate("window.__tbot.geo.x0") == 250
            assert sample(page)["resyncs"] == 0
            page.evaluate("orangeBoard = false; render()")
            page.wait_for_function("window.__tbot.state.placed >= 12")
            assert sample(page)["resyncs"] == 0
            print("Orange board found past the decoy; 12 confirmed placements across the theme change.", flush=True)
            for skin in ("darkrim", "borderless", "mono", "gradient"):
                page.goto((ROOT / "tests/speed-board.html").as_uri() + "?reader&skin=" + skin)
                check = page.evaluate("""() => {
                  const b = window.__tbot;
                  b.grabFrame(true); b.geo = b.calibrate();
                  return b.geo && {geometry:b.geo, queue:b.readQueue(), expected:queue,
                    current:b.detectActive()?.p};
                }""")
                assert check and check["queue"] == check["expected"] and check["current"] == "T", (skin, check)
                page.keyboard.press("F8")
                page.wait_for_function("window.__tbot.state.placed >= 12", timeout=20000)
                assert sample(page)["resyncs"] == 0
                assert page.evaluate("window.__tbot.state.mismatches") == 0
                print(skin, check["geometry"], "12 confirmed pieces", flush=True)
            page.goto((ROOT / "tests/speed-board.html").as_uri() + "?reader&skin=borderless")
            page.evaluate("""() => {
              ctx.clearRect(474, 75 + 9*20, 100, 140);
              window.inputs = 0;
              document.addEventListener('keydown', e => { if (!e.isTrusted) window.inputs++; });
            }""")
            page.keyboard.press("F8")
            page.wait_for_function("window.__tbot.state.noQueue >= 2")
            assert page.evaluate("window.inputs") == 0
            print("Incomplete board ignored; no game inputs sent.", flush=True)
            return

        pages = []
        for seat in (1, 2):
            profile = args.profiles / f"brave-{seat}"
            if not (profile / "Default").is_dir():
                raise RuntimeError(f"Missing dedicated player profile: {profile}")
            context = pw.chromium.launch_persistent_context(
                profile, executable_path=args.brave, headless=not args.headed,
                no_viewport=args.headed, viewport=None if args.headed else {"width": 1280, "height": 800},
                args=["--mute-audio"],
            )
            stack.callback(context.close)
            page = context.pages[-1]
            stack.callback(capture_failure, page, seat, args.profiles)
            if args.headed:
                page.bring_to_front()
                width, height = page.evaluate("[Math.floor(screen.availWidth/2), screen.availHeight]")
                cdp = context.new_cdp_session(page)
                window_id = cdp.send("Browser.getWindowForTarget")["windowId"]
                cdp.send("Browser.setWindowBounds", {"windowId": window_id, "bounds": {"windowState": "normal"}})
                cdp.send("Browser.setWindowBounds", {"windowId": window_id, "bounds": {
                    "left": (seat - 1) * width, "top": 0, "width": width, "height": height}})
                # Both games need active-page focus while the other player
                # owns the OS keyboard. Each bot dispatches to its own page.
                cdp.send("Emulation.setFocusEmulationEnabled", {"enabled": True})
            script = args.opponent_script if seat == 1 and args.opponent_script else ROOT / "tetris-bot.user.js"
            page.add_init_script(path=script.resolve())
            pages.append(page)
        host, guest = pages
        enter_game(host, SITE, args.headed)
        click_game_label(host, "MULTIPLAYER")
        click_game_label(host, "CUSTOM GAME")
        click_game_label(host, "PRIVATE ROOM")
        code = host.locator("#roomid_container")
        expect(code).to_be_visible()
        room = re.search(r"#([A-Z0-9_-]+)", code.inner_text())
        if not room:
            raise RuntimeError("Could not read private room code")
        enter_game(guest, SITE + room[0], args.headed)
        expect(visible_text(host, "PLAYERS (2)")).to_be_visible(timeout=60000)
        print("Both players in private room", room[0], flush=True)
        for page in pages:
            set_speed(page, 2)
            expect(page.get_by_role("slider", name="Bot speed")).to_have_attribute("aria-valuetext", "2 PPS")
        start_button = host.locator("#startroom")
        stalled_rounds = []
        for round_number in range(1, args.rounds + 1):
            before = [sample(page) for page in pages]
            for page in pages:
                page.keyboard.press("F8")
                expect(page.locator("#tbot-controls button")).to_have_attribute("aria-pressed", "true")
            start_button.click(timeout=15000)
            start_button.wait_for(state="hidden", timeout=10000)
            print("Started", round_number, "at 2 PPS", flush=True)
            for page, baseline in zip(pages, before):
                page.wait_for_function("n => window.__tbot.state.placed >= n + 2",
                                       arg=baseline["locks"], timeout=45000)
            print("Both seats playing:", [sample(page)["locks"] for page in pages], flush=True)
            for seat, page in enumerate(pages, 1):
                visible_text(page, re.compile("^lines sent$", re.I)).wait_for(timeout=240000)
                if page.locator("#tbot-controls button").get_attribute("aria-pressed") == "true":
                    page.keyboard.press("F8")
                pps_label = visible_text(page, re.compile("^pieces per second$", re.I))
                rate = pps_label.locator("..").inner_text().replace("\n", " ")
                print("Seat", seat, rate, flush=True)
                if seat == 1:
                    page.screenshot(path=args.profiles / "last-private-result.png")
                    survivor = visible_text(page, re.compile("^survivor$", re.I))
                    if survivor.count():
                        print("Winner row:", survivor.locator("../..").inner_text().splitlines(), flush=True)
            after = [sample(page) for page in pages]
            if any(b["confirmed"] == a["confirmed"] for a, b in zip(before, after)):
                stalled_rounds.append(round_number)
            print("Finished", round_number, json.dumps([
                {key: b[key] - a[key] for key in ("confirmed", "lines", "garbage", "resyncs", "soft", "hard", "alternate", "reconsidered") if key in a}
                for a, b in zip(before, after)]), flush=True)
            if round_number < args.rounds:
                for page in pages:
                    click_game_label(page, re.compile("^next$", re.I))
        if stalled_rounds:
            raise RuntimeError(f"A player had no confirmed placements in rounds {stalled_rounds}")


if __name__ == "__main__":
    main()
