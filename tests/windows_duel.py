"""Run live_duel.py on its own Windows desktop without switching input focus."""
import ctypes
from ctypes import wintypes
from pathlib import Path
import runpy
import subprocess
import sys
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[1]
LOG_DIR = ROOT / ".duel"
GAME_TEST = ROOT / "tests" / "live_duel.py"
user32 = ctypes.WinDLL("user32", use_last_error=True)
kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)


class StartupInfo(ctypes.Structure):
    _fields_ = [
        ("cb", wintypes.DWORD), ("reserved", wintypes.LPWSTR), ("desktop", wintypes.LPWSTR),
        ("title", wintypes.LPWSTR),
        *((name, wintypes.DWORD) for name in ("x", "y", "width", "height", "cols", "rows", "fill", "flags")),
        ("show", wintypes.WORD), ("reserved_size", wintypes.WORD), ("reserved_ptr", ctypes.c_void_p),
        ("stdin", wintypes.HANDLE), ("stdout", wintypes.HANDLE), ("stderr", wintypes.HANDLE),
    ]


class ProcessInfo(ctypes.Structure):
    _fields_ = [("process", wintypes.HANDLE), ("thread", wintypes.HANDLE),
                ("pid", wintypes.DWORD), ("tid", wintypes.DWORD)]


def worker(desktop_name, args):
    user32.GetThreadDesktop.restype = wintypes.HANDLE
    desk = user32.GetThreadDesktop(kernel32.GetCurrentThreadId())
    actual = ctypes.create_unicode_buffer(256)
    if not user32.GetUserObjectInformationW(wintypes.HANDLE(desk), 2, actual, ctypes.sizeof(actual), None):
        raise ctypes.WinError(ctypes.get_last_error())
    if actual.value != desktop_name:
        raise RuntimeError("Test worker did not inherit the isolated desktop")
    sys.argv = [str(GAME_TEST), "--headed", *args]
    runpy.run_path(str(GAME_TEST), run_name="__main__")


def launch(args):
    name = "TetrisTest-" + uuid4().hex
    print(f"Match log: {LOG_DIR / (name + '.log')}", flush=True)
    user32.CreateDesktopW.restype = wintypes.HANDLE
    desktop = user32.CreateDesktopW(name, None, None, 0, 0x01FF, None)
    if not desktop:
        raise ctypes.WinError(ctypes.get_last_error())
    info = ProcessInfo()
    try:
        startup = StartupInfo()
        startup.cb = ctypes.sizeof(startup)
        startup.desktop = name
        command = subprocess.list2cmdline([sys.executable, str(Path(__file__).resolve()), "--worker", name, *args])
        ok = kernel32.CreateProcessW(None, ctypes.create_unicode_buffer(command), None, None, False,
                                     subprocess.CREATE_NO_WINDOW, None, None,
                                     ctypes.byref(startup), ctypes.byref(info))
        if not ok:
            raise ctypes.WinError(ctypes.get_last_error())
        status = kernel32.WaitForSingleObject(wintypes.HANDLE(info.process), 0xFFFFFFFF)
        code = wintypes.DWORD()
        if status != 0 or not kernel32.GetExitCodeProcess(wintypes.HANDLE(info.process), ctypes.byref(code)):
            raise ctypes.WinError(ctypes.get_last_error())
        return code.value
    finally:
        for handle in (info.thread, info.process):
            if handle:
                kernel32.CloseHandle(wintypes.HANDLE(handle))
        user32.CloseDesktop(wintypes.HANDLE(desktop))


if __name__ == "__main__":
    if sys.argv[1:2] == ["--worker"]:
        import traceback
        with (LOG_DIR / (sys.argv[2] + ".log")).open("w", encoding="utf-8", buffering=1) as log:
            sys.stdout = sys.stderr = log
            try:
                worker(sys.argv[2], sys.argv[3:])
            except Exception:
                traceback.print_exc()
                sys.exit(1)
    else:
        LOG_DIR.mkdir(exist_ok=True)
        sys.exit(launch(sys.argv[1:]))
