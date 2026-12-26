"""Tiny Windows probe used by the taskbar bar window.

Prints one JSON line every ~100 ms with:
  - taskbar rectangles (primary + secondary), tray boundary, start boundary
  - whether a foreground window is truly fullscreen
  - current left mouse button state
  - current taskbar light/dark theme

Kept dependency-free (ctypes only) so it can be frozen with PyInstaller.
"""

import ctypes
import ctypes.wintypes as wt
import json
import sys
import threading
import time

try:
    import winreg
except Exception:  # pragma: no cover - non Windows safety
    winreg = None

user32 = ctypes.windll.user32
gdi32 = ctypes.windll.gdi32
kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
if hasattr(kernel32, "OpenProcess"):
    kernel32.OpenProcess.restype = wt.HANDLE
    kernel32.OpenProcess.argtypes = [wt.DWORD, wt.BOOL, wt.DWORD]
    kernel32.QueryFullProcessImageNameW.restype = wt.BOOL
    kernel32.QueryFullProcessImageNameW.argtypes = [wt.HANDLE, wt.DWORD, wt.LPWSTR, ctypes.POINTER(wt.DWORD)]
    kernel32.CloseHandle.restype = wt.BOOL
    kernel32.CloseHandle.argtypes = [wt.HANDLE]

try:
    # Per-monitor DPI aware so window rectangles use physical pixels.
    ctypes.windll.shcore.SetProcessDpiAwareness(2)
except Exception:
    try:
        user32.SetProcessDPIAware()
    except Exception:
        pass


class RECT(ctypes.Structure):
    _fields_ = [("left", wt.LONG), ("top", wt.LONG), ("right", wt.LONG), ("bottom", wt.LONG)]


class MONITORINFO(ctypes.Structure):
    _fields_ = [
        ("cbSize", wt.DWORD),
        ("rcMonitor", RECT),
        ("rcWork", RECT),
        ("dwFlags", wt.DWORD),
    ]


class MONITORINFOEX(ctypes.Structure):
    _fields_ = [
        ("cbSize", wt.DWORD),
        ("rcMonitor", RECT),
        ("rcWork", RECT),
        ("dwFlags", wt.DWORD),
        ("szDevice", wt.WCHAR * 32),
    ]


def get_rect(hwnd):
    r = RECT()
    if not hwnd or not user32.GetWindowRect(hwnd, ctypes.byref(r)):
        return None
    return (r.left, r.top, r.right, r.bottom)


def get_monitor_ex(hwnd):
    """Returns ((l, t, r, b), device_name) for the monitor nearest to hwnd."""
    MONITOR_DEFAULTTONEAREST = 2
    hmon = user32.MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST)
    mi = MONITORINFOEX()
    mi.cbSize = ctypes.sizeof(MONITORINFOEX)
    if not hmon or not user32.GetMonitorInfoW(hmon, ctypes.byref(mi)):
        return None, ""
    r = mi.rcMonitor
    return (r.left, r.top, r.right, r.bottom), str(mi.szDevice or "")


def class_name(hwnd):
    buf = ctypes.create_unicode_buffer(160)
    user32.GetClassNameW(hwnd, buf, 160)
    return buf.value


def enum_children(parent):
    children = []
    EnumProc = ctypes.WINFUNCTYPE(ctypes.c_bool, wt.HWND, wt.LPARAM)

    def cb(hwnd, lparam):
        try:
            if user32.GetParent(hwnd) == parent:
                children.append(hwnd)
        except Exception:
            pass
        return True

    user32.EnumChildWindows(parent, EnumProc(cb), 0)
    return children


def find_child_by_class(parent, names):
    for child in enum_children(parent):
        if class_name(child) in names:
            return child
    return 0


STANDARD_CHILD_CLASSES = {
    "Start",
    "TrayDummySearchControl",
    "DynamicContent1",
    "DynamicContent2",
    "Button",
    "Static",
    "ToolbarWindow32",
    "ReBarWindow32",
    "TrayNotifyWnd",
    "MSTaskSwWClass",
    "MSTaskListWClass",
    "WorkerW",
    "ClockButton",
    "TrayClockWClass",
    "TrayInputIndicatorWClass",
    "IMEModeButton",
    "InputIndicatorButton",
    "TrayButton",
    "TrayShowDesktopButtonWClass",
    "SysPager",
    "SearchApp",
    "Windows.UI.Core.CoreWindow",
}


# Last trustworthy tray / clock boundary per taskbar window. Opening the Start
# menu or focusing the taskbar makes Explorer temporarily detach TrayNotifyWnd
# (and third-party toolbar widgets) from Shell_TrayWnd; without this cache the
# boundary snaps to the coarse fallback and shoves the bar across the taskbar.
_TRAY_CACHE = {}
_TRAY_CACHE_MAX = 16


def taskbar_info(hwnd, primary):
    rect = get_rect(hwnd)
    if not rect:
        return None
    l, t, r, b = rect
    w, h = r - l, b - t
    mon, device = get_monitor_ex(hwnd)
    if not mon:
        return None
    ml, mt, mr, mb = mon

    horizontal = w >= h
    visible = bool(user32.IsWindowVisible(hwnd))
    if visible:
        if horizontal:
            ix = max(0, min(r, mr) - max(l, ml))
            iy = max(0, min(b, mb) - max(t, mt))
            # Taskbar slides almost completely off-screen when auto-hidden.
            visible = ix > w * 0.5 and iy >= 8
        else:
            ix = max(0, min(r, mr) - max(l, ml))
            iy = max(0, min(b, mb) - max(t, mt))
            visible = iy > h * 0.5 and ix >= 8

    # Along the taskbar's long axis: the tray/clock boundary and the start
    # boundary. Horizontal taskbars run left to right, vertical ones top to
    # bottom. ``tray``/``start`` keep their historical names.
    start_at = None
    tray_edges = []
    for cls_name in ("TrayNotifyWnd", "ClockButton", "TrayClockWClass"):
        child = find_child_by_class(hwnd, {cls_name})
        if not child:
            continue
        cr = get_rect(child)
        if not cr:
            continue
        edge = cr[0] if horizontal else cr[1]
        tray_edges.append(edge)

    if horizontal:
        center = l + w / 2.0
        for child in enum_children(hwnd):
            if not user32.IsWindowVisible(child):
                continue
            cls = class_name(child)
            if cls in STANDARD_CHILD_CLASSES:
                continue
            cr = get_rect(child)
            if not cr:
                continue
            cl, ct, crid, cb = cr
            cw, ch = crid - cl, cb - ct
            if cw < 24 or ch < 12:
                continue
            # Must sit inside the taskbar band.
            if ct < t - 2 or cb > b + 2:
                continue
            if cl > center:
                tray_edges.append(cl)

    tray_fallback = False
    tray_at = min(tray_edges) if tray_edges else None
    if tray_at is not None:
        _TRAY_CACHE[int(hwnd)] = tray_at
        if len(_TRAY_CACHE) > _TRAY_CACHE_MAX:
            for stale in list(_TRAY_CACHE.keys())[:-_TRAY_CACHE_MAX]:
                _TRAY_CACHE.pop(stale, None)
    else:
        # Shell flyouts / taskbar activation hide the tray children for a
        # moment. Keep the last real boundary instead of jumping to fallback.
        cached = _TRAY_CACHE.get(int(hwnd))
        if cached is not None and l < cached <= r:
            tray_at = cached
        else:
            tray_at = (r - min(180, int(w * 0.25))) if horizontal else (b - min(180, int(h * 0.25)))
        tray_fallback = True

    start_btn = find_child_by_class(hwnd, {"Start"})
    start_at = l if horizontal else t
    if start_btn:
        sr = get_rect(start_btn)
        if sr:
            start_at = sr[2] if horizontal else sr[3]

    return {
        "primary": bool(primary),
        "hwnd": int(hwnd),
        "device": device,
        "x": l,
        "y": t,
        "w": w,
        "h": h,
        "horizontal": bool(horizontal),
        "visible": bool(visible),
        "tray": int(tray_at),
        "trayFallback": bool(tray_fallback),
        "start": int(start_at),
        "mon": {"l": ml, "t": mt, "r": mr, "b": mb},
    }


def collect_taskbars():
    bars = []
    prim = user32.FindWindowW("Shell_TrayWnd", None)
    if prim:
        info = taskbar_info(prim, True)
        if info:
            bars.append(info)
    # Secondary taskbars: enumerate top-level windows by class.
    EnumWindowsProc = ctypes.WINFUNCTYPE(ctypes.c_bool, wt.HWND, wt.LPARAM)
    found = []

    def cb(hwnd, lparam):
        try:
            cls = class_name(hwnd)
            if cls == "Shell_SecondaryTrayWnd":
                found.append(hwnd)
        except Exception:
            pass
        return True

    user32.EnumWindows(EnumWindowsProc(cb), 0)
    for hwnd in found:
        info = taskbar_info(hwnd, False)
        if info:
            bars.append(info)
    bars.sort(key=lambda item: (item["mon"]["l"], item["mon"]["t"]))
    return bars


SHELL_FG_CLASSES = {
    "Progman",
    "WorkerW",
    "Shell_TrayWnd",
    "Shell_SecondaryTrayWnd",
    "Windows.UI.Core.CoreWindow",
    "ApplicationManager_DesktopShellWindow",
    "MultitaskingViewFrame",
    # Desktop organizer / wallpaper layers that sit on the desktop as borderless
    # full-screen windows (e.g. Tencent Desktop Organizer). They are not
    # fullscreen applications and must never hide the bar.
    "TXMiniSkin",
    "SHELLDLL_DefView",
    "SysListView32",
}


def is_foreground_fullscreen():
    fg = user32.GetForegroundWindow()
    if not fg:
        return False
    if class_name(fg) in SHELL_FG_CLASSES:
        return False
    r = get_rect(fg)
    if not r:
        return False
    l, t, rr, b = r
    mon, _device = get_monitor_ex(fg)
    if not mon:
        return False
    ml, mt, mr, mb = mon
    # A regular maximized window (with a caption) is not fullscreen; it only
    # fills the screen on auto-hide taskbar setups.
    GWL_STYLE = -16
    WS_CAPTION = 0x00C00000
    style = user32.GetWindowLongW(fg, GWL_STYLE)
    if (style & WS_CAPTION) == WS_CAPTION:
        return False
    # Desktop layers may span every monitor (virtual desktop). A real fullscreen
    # application fills one monitor and does not extend far past its edges.
    TOLERANCE = 16
    if l < ml - TOLERANCE or t < mt - TOLERANCE or rr > mr + TOLERANCE or b > mb + TOLERANCE:
        return False
    return l <= ml + 1 and t <= mt + 1 and rr >= mr - 1 and b >= mb - 1


# Shell surfaces that open above the taskbar as their own topmost windows:
# the Start menu, search, quick settings / notification center, tray overflow
# and Task View. While one of them is in front, the bar must not re-assert
# itself on top, or it would cover the flyout.
SHELL_POPUP_CLASSES = {
    "Windows.UI.Core.CoreWindow",
    "XamlExplorerHostIslandWindow",
    "MultitaskingViewFrame",
    "NotifyIconOverflowWindow",
    "TopLevelWindowForOverflowXamlIsland",
    "ForegroundStaging",
}

# System flyouts that run in their own shell process on Windows 10/11
# (Start, search, quick settings / notification center).
POPUP_PROCESS_NAMES = {
    "startmenuexperiencehost.exe",
    "searchhost.exe",
    "searchapp.exe",
    "shellexperiencehost.exe",
}

# Foreground windows owned by explorer.exe that are NOT flyouts: desktop
# layers, the taskbar itself and ordinary File Explorer windows.
NORMAL_EXPLORER_CLASSES = {
    "CabinetWClass",
    "ExploreWClass",
    "Progman",
    "WorkerW",
    "SHELLDLL_DefView",
    "SysListView32",
    "TXMiniSkin",
    "Shell_TrayWnd",
    "Shell_SecondaryTrayWnd",
}


def window_process_name(hwnd):
    """Executable base name (lower-case) owning hwnd, or "" when unknown."""
    try:
        pid = wt.DWORD(0)
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        if not pid.value:
            return ""
        handle = kernel32.OpenProcess(0x1000, False, pid.value)  # PROCESS_QUERY_LIMITED_INFORMATION
        if not handle:
            return ""
        try:
            size = wt.DWORD(520)
            buf = ctypes.create_unicode_buffer(520)
            if not kernel32.QueryFullProcessImageNameW(handle, 0, buf, ctypes.byref(size)):
                return ""
            return buf.value.replace("\\", "/").rsplit("/", 1)[-1].lower()
        finally:
            kernel32.CloseHandle(handle)
    except Exception:
        return ""


def shell_popup_open():
    fg = user32.GetForegroundWindow()
    if not fg:
        return False
    try:
        cls = class_name(fg)
        if cls in SHELL_POPUP_CLASSES:
            return True
        # Windows 11 新壳层：XAML 弹层类名常带 Xaml 前缀或 Windows.UI.* 命名空间。
        if cls.startswith("Xaml") or cls.startswith("Windows.UI."):
            return True
        if cls in NORMAL_EXPLORER_CLASSES:
            return False
        proc = window_process_name(fg)
        if proc in POPUP_PROCESS_NAMES:
            return True
        # Explorer 承载的托盘展开 / 任务栏右键 / 任务视图等弹层（普通文件夹窗口已在上方排除）。
        if proc == "explorer.exe":
            return True
        return False
    except Exception:
        return False


def taskbar_theme():
    if winreg is None:
        return "dark"
    try:
        key = winreg.OpenKey(
            winreg.HKEY_CURRENT_USER,
            r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize",
        )
        value, _ = winreg.QueryValueEx(key, "SystemUsesLightTheme")
        return "light" if int(value) == 1 else "dark"
    except Exception:
        return "dark"


def left_button_down():
    return bool(user32.GetAsyncKeyState(0x01) & 0x8000)


# ---------------------------------------------------------------------------
# Bar z-order guard
#
# The bar is a topmost window sitting inside the taskbar band. Whenever the
# taskbar itself is activated (tray flyout opens/closes, a taskbar button or
# Task Manager launches), Windows moves Shell_TrayWnd above other topmost
# windows for a few frames. Polling at 100 ms is far too slow to repair that,
# so the app passes the bar's HWND and this thread re-raises it within a frame
# the moment the taskbar covers it. Anything else on top (Start menu, tray
# flyout, Alt+Tab, fullscreen apps) is left alone.
# ---------------------------------------------------------------------------

GA_ROOT = 2
SWP_NOSIZE = 0x0001
SWP_NOMOVE = 0x0002
SWP_NOACTIVATE = 0x0010
SWP_NOOWNERZORDER = 0x0200
HWND_TOPMOST = wt.HWND(-1)
TASKBAR_CLASSES = {"Shell_TrayWnd", "Shell_SecondaryTrayWnd"}

class POINT(ctypes.Structure):
    _fields_ = [("x", wt.LONG), ("y", wt.LONG)]

user32.WindowFromPoint.restype = wt.HWND
user32.WindowFromPoint.argtypes = [POINT]
user32.GetAncestor.restype = wt.HWND
user32.GetAncestor.argtypes = [wt.HWND, wt.UINT]
user32.SetWindowPos.restype = wt.BOOL
user32.SetWindowPos.argtypes = [wt.HWND, wt.HWND, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wt.UINT]
user32.FindWindowW.restype = wt.HWND
user32.FindWindowW.argtypes = [wt.LPCWSTR, wt.LPCWSTR]
user32.IsWindow.restype = wt.BOOL
user32.IsWindow.argtypes = [wt.HWND]


def bar_guard_loop(initial_hwnd, title):
    """Keep the app's bar above the taskbar when Windows raises the taskbar."""
    hwnd = initial_hwnd or 0
    while True:
        try:
            if not hwnd or not user32.IsWindow(hwnd):
                hwnd = int(user32.FindWindowW(None, title) or 0) if title else 0
            if hwnd and user32.IsWindowVisible(hwnd):
                r = get_rect(hwnd)
                if r:
                    cx = (r[0] + r[2]) // 2
                    cy = (r[1] + r[3]) // 2
                    top = user32.WindowFromPoint(POINT(cx, cy))
                    root = user32.GetAncestor(top, GA_ROOT) if top else 0
                    if root and root != hwnd and class_name(root) in TASKBAR_CLASSES:
                        user32.SetWindowPos(
                            hwnd,
                            HWND_TOPMOST,
                            0, 0, 0, 0,
                            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER,
                        )
        except Exception:
            pass
        time.sleep(0.012)


def parse_guard_args():
    hwnd = 0
    title = ""
    for arg in sys.argv[1:]:
        if arg.startswith("--bar-hwnd="):
            try:
                hwnd = int(arg.split("=", 1)[1])
            except Exception:
                hwnd = 0
        elif arg.startswith("--bar-title="):
            title = arg.split("=", 1)[1]
    return hwnd, title


def main():
    once = "--once" in sys.argv
    last_theme = None
    last_line = None
    last_emit = 0.0
    if not once:
        guard_hwnd, guard_title = parse_guard_args()
        if guard_hwnd or guard_title:
            threading.Thread(
                target=bar_guard_loop,
                args=(guard_hwnd, guard_title),
                daemon=True,
            ).start()
    while True:
        try:
            bars = collect_taskbars()
            theme = taskbar_theme()
            payload = {
                "taskbars": bars,
                "fgFull": is_foreground_fullscreen(),
                "shellPopup": shell_popup_open(),
                "lbutton": left_button_down(),
                "theme": theme,
            }
            if theme != last_theme:
                payload["themeChanged"] = True
                last_theme = theme
            line = json.dumps(payload, separators=(",", ":"))
            # Only write when something changed (or as a once-a-second
            # heartbeat): the pipe and the reader's JSON.parse no longer run
            # ten times a second for an idle taskbar.
            now = time.monotonic()
            if once or line != last_line or now - last_emit >= 1.0:
                sys.stdout.write(line + "\n")
                sys.stdout.flush()
                last_line = line
                last_emit = now
                if once:
                    return
        except BrokenPipeError:
            return
        except Exception:
            try:
                sys.stdout.write('{"error":true}\n')
                sys.stdout.flush()
            except Exception:
                return
        time.sleep(0.1)


if __name__ == "__main__":
    main()
