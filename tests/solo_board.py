"""Check solo practice and the rendered board in an isolated headless browser."""
import argparse
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]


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


def check_humanness_drag(page, canvas_fullscreen):
    style = page.locator('#tbot-controls input[aria-label="Humanness"]')
    page.add_style_tag(content="input[type=range] { display:none !important }")
    page.locator("#tbot-controls").evaluate("el => el.remove()")
    for fullscreen in (False, True):
        if fullscreen:
            target = "canvas" if canvas_fullscreen else "body"
            page.locator(target).evaluate("el => el.requestFullscreen()")
            page.wait_for_function("() => document.fullscreenElement?.contains(document.querySelector('#tbot-controls'))")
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
    expect(slider).to_have_attribute("aria-valuetext", "3.00 s/piece")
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
    assert all(2900 < gap < 3750 for gap in gaps), gaps
    assert page.evaluate("drawn.size") > 24
    for percent, label in [(50, "Decent player"), (11, "Good player")]:
        slider.evaluate("(el, value) => { el.value = value; el.dispatchEvent(new Event('input')); }", percent)
        expect(page.locator("#strategy")).to_have_text(f"{percent}% human · {label}")
    slider.press("ArrowLeft")
    expect(page.locator("#strategy")).to_have_text("10% human · Good player")
    slider.press("Home")
    expect(page.locator("#strategy")).to_have_text("0% human · Perfect play")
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
    parser.add_argument("--canvas-fullscreen", action="store_true",
                        help="Test the raw canvas instead of the whole page in fullscreen.")
    args = parser.parse_args()
    with sync_playwright() as pw:
        with pw.chromium.launch(executable_path=args.brave, headless=True) as browser:
            check_solo(browser)
            page = browser.new_page()
            page.goto((ROOT / "tests/speed-board.html").as_uri() + "?reader")
            check_slider(page)
            check_humanness_drag(page, args.canvas_fullscreen)
            style = page.get_by_role("slider", name="Humanness")
            expect(style).to_have_attribute("aria-valuetext", "100% human · Bad player · 3.00 s/piece")
            set_speed(page, 0)
            page.keyboard.press("F8")
            page.wait_for_function("window.lockTimes.length >= 3")
            human_gaps = page.evaluate("lockTimes.slice(1).map((t,i) => t-lockTimes[i])")
            assert all(2750 <= gap < 4000 for gap in human_gaps), human_gaps
            assert page.evaluate("lockKinds.slice(0, 3)") == ["soft"] * 3
            style.press("Home")
            expect(style).to_have_attribute("aria-valuetext", "0% human · Perfect play · Full speed")
            assert page.evaluate("window.__tbot.CFG.botPercent") == 100
            start = page.evaluate("lockTimes.length")
            page.wait_for_function("n => lockTimes.length >= n + 6", arg=start)
            instant_gaps = page.evaluate("n => lockTimes[n+5] - lockTimes[n+1]", start)
            assert instant_gaps / 4 < min(human_gaps) / 2
            assert page.evaluate("lockKinds.slice(-5)") == ["hard"] * 5
            page.keyboard.press("F8")
            page.reload()
            expect(style).to_have_attribute("aria-valuetext", "0% human · Perfect play · Full speed")
            style.press("ArrowRight")
            expect(style).to_have_attribute("aria-valuetext", "1% human · Good player · 0.05 s/piece")
            style.press("Escape")
            expect(style).not_to_be_focused()
            print("TETR.IO panel on rendered board:", human_gaps, "ms between Human locks,",
                  round(instant_gaps / 4), "ms/piece on Instant.", flush=True)
            # At 1% Humanness every placement should use a hard drop.
            set_speed(page, 2)
            page.keyboard.press("F8")
            page.wait_for_function("window.lockTimes.length >= 8")
            times = page.evaluate("window.lockTimes.slice(0, 8)")
            gaps = [b-a for a,b in zip(times, times[1:])]
            assert min(gaps) >= 498, gaps
            kinds = page.evaluate("window.lockKinds.slice(0, 8)")
            assert kinds == ["hard"] * 8, kinds
            print("2 PPS cap:", round(7000 / (times[-1]-times[0]), 2), "PPS from 8 locks", kinds)
            style.press("Home")
            style.press("Escape")
            set_speed(page, 0)
            start = page.evaluate("window.lockTimes.length")
            page.wait_for_function("n => window.lockTimes.length >= n + 12", arg=start)
            times = page.evaluate("n => window.lockTimes.slice(n, n + 12)", start)
            fast_pps = 11000 / (times[-1] - times[0])
            assert fast_pps > 2 and sample(page)["confirmed"] >= 17
            assert sample(page)["resyncs"] == 0
            page.keyboard.press("F8")
            expect(page.locator("#tbot-controls button")).to_have_attribute("aria-pressed", "false")
            print("Unlimited:", round(fast_pps, 2), "PPS from 12 Instant drops", sample(page))


if __name__ == "__main__":
    main()
