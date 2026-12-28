//go:build windows

// Tiny Windows probe used by the taskbar bar window.
//
// Prints one JSON line every ~100 ms with:
//   - taskbar rectangles (primary + secondary), tray boundary, start boundary
//   - whether a foreground window is truly fullscreen
//   - whether a shell flyout (Start, quick settings, tray overflow) is open
//   - current left mouse button state
//   - current taskbar light/dark theme
//
// Uses only the Go standard library (syscall + win32) so it builds into a
// single small executable with: go build -trimpath -ldflags "-s -w -H=windowsgui"
package main

import (
	"encoding/json"
	"os"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unsafe"
)

var (
	user32   = syscall.NewLazyDLL("user32.dll")
	shell32  = syscall.NewLazyDLL("shell32.dll")
	dwmapi   = syscall.NewLazyDLL("dwmapi.dll")
	kernel32 = syscall.NewLazyDLL("kernel32.dll")
	shcore   = syscall.NewLazyDLL("shcore.dll")
	advapi32 = syscall.NewLazyDLL("advapi32.dll")

	pGetWindowRect               = user32.NewProc("GetWindowRect")
	pIsWindowVisible             = user32.NewProc("IsWindowVisible")
	pIsWindow                    = user32.NewProc("IsWindow")
	pMonitorFromWindow           = user32.NewProc("MonitorFromWindow")
	pGetMonitorInfoW             = user32.NewProc("GetMonitorInfoW")
	pGetClassNameW               = user32.NewProc("GetClassNameW")
	pEnumChildWindows            = user32.NewProc("EnumChildWindows")
	pEnumWindows                 = user32.NewProc("EnumWindows")
	pGetParent                   = user32.NewProc("GetParent")
	pGetWindowLongW              = user32.NewProc("GetWindowLongW")
	pGetWindowThreadProcessId    = user32.NewProc("GetWindowThreadProcessId")
	pGetForegroundWindow         = user32.NewProc("GetForegroundWindow")
	pGetAsyncKeyState            = user32.NewProc("GetAsyncKeyState")
	pWindowFromPoint             = user32.NewProc("WindowFromPoint")
	pGetAncestor                 = user32.NewProc("GetAncestor")
	pSetWindowPos                = user32.NewProc("SetWindowPos")
	pFindWindowW                 = user32.NewProc("FindWindowW")
	pSetProcessDPIAware          = user32.NewProc("SetProcessDPIAware")
	pSHAppBarMessage             = shell32.NewProc("SHAppBarMessage")
	pSHQueryUserNotificationState = shell32.NewProc("SHQueryUserNotificationState")
	pDwmGetWindowAttribute       = dwmapi.NewProc("DwmGetWindowAttribute")
	pOpenProcess                 = kernel32.NewProc("OpenProcess")
	pQueryFullProcessImageNameW  = kernel32.NewProc("QueryFullProcessImageNameW")
	pCloseHandle                 = kernel32.NewProc("CloseHandle")
	pSetProcessDpiAwareness      = shcore.NewProc("SetProcessDpiAwareness")
	pRegOpenKeyExW               = advapi32.NewProc("RegOpenKeyExW")
	pRegQueryValueExW            = advapi32.NewProc("RegQueryValueExW")
	pRegCloseKey                 = advapi32.NewProc("RegCloseKey")
)

type RECT struct {
	L, T, R, B int32
}

type MONITORINFOEX struct {
	CbSize    uint32
	RcMonitor RECT
	RcWork    RECT
	DwFlags   uint32
	SzDevice  [32]uint16
}

type APPBARDATA struct {
	CbSize           uint32
	Hwnd             uintptr
	UCallbackMessage uint32
	UEdge            uint32
	Rc               RECT
	LParam           uintptr
}

type POINT struct {
	X, Y int32
}

type Mon struct {
	L int32 `json:"l"`
	T int32 `json:"t"`
	R int32 `json:"r"`
	B int32 `json:"b"`
}

type Taskbar struct {
	Primary      bool   `json:"primary"`
	Hwnd         uint64 `json:"hwnd"`
	Device       string `json:"device"`
	X            int32  `json:"x"`
	Y            int32  `json:"y"`
	W            int32  `json:"w"`
	H            int32  `json:"h"`
	Horizontal   bool   `json:"horizontal"`
	Visible      bool   `json:"visible"`
	Tray         int32  `json:"tray"`
	TrayFallback bool   `json:"trayFallback"`
	Start        int32  `json:"start"`
	Mon          Mon    `json:"mon"`
	// Fullscreen 表示该任务栏所在显示器当前被一个可见的全屏窗口盖住
	// （不管它是不是前台窗口），用于游戏全屏时切到副屏输入条也不冒出来。
	Fullscreen bool `json:"fullscreen"`
}

type Payload struct {
	Taskbars     []Taskbar `json:"taskbars"`
	FgFull       bool      `json:"fgFull"`
	ShellPopup   bool      `json:"shellPopup"`
	Lbutton      bool      `json:"lbutton"`
	Theme        string    `json:"theme"`
	ThemeChanged *bool     `json:"themeChanged,omitempty"`
}

func init() {
	// Per-monitor DPI aware so window rectangles use physical pixels.
	if err := pSetProcessDpiAwareness.Find(); err == nil {
		if r, _, _ := pSetProcessDpiAwareness.Call(2); r == 0 {
			return
		}
	}
	pSetProcessDPIAware.Call()
}

func ptrArg(p *uint16) uintptr {
	if p == nil {
		return 0
	}
	return uintptr(unsafe.Pointer(p))
}

func getRect(hwnd uintptr) (RECT, bool) {
	var r RECT
	if hwnd == 0 {
		return r, false
	}
	ret, _, _ := pGetWindowRect.Call(hwnd, uintptr(unsafe.Pointer(&r)))
	if ret == 0 {
		return r, false
	}
	return r, true
}

// getMonitorEx returns the monitor rect and device name nearest to hwnd.
func getMonitorEx(hwnd uintptr) (RECT, string, bool) {
	const monitorDefaultToNearest = 2
	hmon, _, _ := pMonitorFromWindow.Call(hwnd, monitorDefaultToNearest)
	if hmon == 0 {
		return RECT{}, "", false
	}
	var mi MONITORINFOEX
	mi.CbSize = uint32(unsafe.Sizeof(mi))
	ret, _, _ := pGetMonitorInfoW.Call(hmon, uintptr(unsafe.Pointer(&mi)))
	if ret == 0 {
		return RECT{}, "", false
	}
	return mi.RcMonitor, syscall.UTF16ToString(mi.SzDevice[:]), true
}

func className(hwnd uintptr) string {
	var buf [160]uint16
	n, _, _ := pGetClassNameW.Call(hwnd, uintptr(unsafe.Pointer(&buf[0])), uintptr(len(buf)))
	if n == 0 {
		return ""
	}
	return syscall.UTF16ToString(buf[:n])
}

func findWindow(class, title string) uintptr {
	var clsPtr, titlePtr *uint16
	if class != "" {
		clsPtr, _ = syscall.UTF16PtrFromString(class)
	}
	if title != "" {
		titlePtr, _ = syscall.UTF16PtrFromString(title)
	}
	ret, _, _ := pFindWindowW.Call(ptrArg(clsPtr), ptrArg(titlePtr))
	return ret
}

func isWindowVisible(hwnd uintptr) bool {
	if hwnd == 0 {
		return false
	}
	ret, _, _ := pIsWindowVisible.Call(hwnd)
	return ret != 0
}

func windowPid(hwnd uintptr) uint32 {
	var pid uint32
	pGetWindowThreadProcessId.Call(hwnd, uintptr(unsafe.Pointer(&pid)))
	return pid
}

// ---------------------------------------------------------------------------
// Window enumeration callbacks (fixed callbacks avoid per-call callback slots)
// ---------------------------------------------------------------------------

var (
	childrenParent uintptr
	childrenFound  []uintptr
	secondaryFound []uintptr
	hitFullscreen  bool
	hitPid         uint32
	hitFg          uintptr
	hitMon         Mon
	hitMonFull     bool

	cbChildren = syscall.NewCallback(func(hwnd, lparam uintptr) uintptr {
		parent, _, _ := pGetParent.Call(hwnd)
		if parent == childrenParent {
			childrenFound = append(childrenFound, hwnd)
		}
		return 1
	})
	cbSecondary = syscall.NewCallback(func(hwnd, lparam uintptr) uintptr {
		if className(hwnd) == "Shell_SecondaryTrayWnd" {
			secondaryFound = append(secondaryFound, hwnd)
		}
		return 1
	})
	cbOtherFullscreen = syscall.NewCallback(func(hwnd, lparam uintptr) uintptr {
		if hwnd == hitFg {
			return 1
		}
		if !isWindowVisible(hwnd) {
			return 1
		}
		if windowPid(hwnd) != hitPid {
			return 1
		}
		if isFullscreenWindow(hwnd) {
			hitFullscreen = true
			return 0
		}
		return 1
	})
	// 任意可见窗口（不限前台、不限进程）盖住了 hitMon 显示器就算全屏占用。
	cbFullscreenOnMon = syscall.NewCallback(func(hwnd, lparam uintptr) uintptr {
		if !isWindowVisible(hwnd) {
			return 1
		}
		if !isBackgroundFullscreenWindow(hwnd) {
			return 1
		}
		r, ok := getRect(hwnd)
		if !ok {
			return 1
		}
		if r.L <= hitMon.L+2 && r.T <= hitMon.T+2 && r.R >= hitMon.R-2 && r.B >= hitMon.B-2 {
			hitMonFull = true
			return 0
		}
		return 1
	})
)

func enumChildren(parent uintptr) []uintptr {
	childrenParent = parent
	childrenFound = childrenFound[:0]
	pEnumChildWindows.Call(parent, cbChildren, 0)
	return append([]uintptr(nil), childrenFound...)
}

func findChildByClass(parent uintptr, names map[string]bool) uintptr {
	for _, child := range enumChildren(parent) {
		if names[className(child)] {
			return child
		}
	}
	return 0
}

var standardChildClasses = map[string]bool{
	"Start":                    true,
	"TrayDummySearchControl":   true,
	"DynamicContent1":          true,
	"DynamicContent2":          true,
	"Button":                   true,
	"Static":                   true,
	"ToolbarWindow32":          true,
	"ReBarWindow32":            true,
	"TrayNotifyWnd":            true,
	"MSTaskSwWClass":           true,
	"MSTaskListWClass":         true,
	"WorkerW":                  true,
	"ClockButton":              true,
	"TrayClockWClass":          true,
	"TrayInputIndicatorWClass": true,
	"IMEModeButton":            true,
	"InputIndicatorButton":     true,
	"TrayButton":               true,
	"TrayShowDesktopButtonWClass": true,
	"SysPager":                 true,
	"SearchApp":                true,
	"Windows.UI.Core.CoreWindow": true,
}

// Last trustworthy tray / clock boundary per taskbar window. Opening the Start
// menu or focusing the taskbar makes Explorer temporarily detach TrayNotifyWnd
// (and third-party toolbar widgets) from Shell_TrayWnd; without this cache the
// boundary snaps to the coarse fallback and shoves the bar across the taskbar.
var (
	trayCache      = map[uintptr]int32{}
	trayCacheOrder []uintptr
)

const trayCacheMax = 16

func clampSub(maxA, maxB, minA, minB int32) int32 {
	a := maxA
	if maxB < a {
		a = maxB
	}
	b := minA
	if minB > b {
		b = minB
	}
	v := a - b
	if v < 0 {
		v = 0
	}
	return v
}

func minI32(a, b int32) int32 {
	if a < b {
		return a
	}
	return b
}

func taskbarInfo(hwnd uintptr, primary bool) (Taskbar, bool) {
	rect, ok := getRect(hwnd)
	if !ok {
		return Taskbar{}, false
	}
	l, t, r, b := rect.L, rect.T, rect.R, rect.B
	w, h := r-l, b-t
	mon, device, ok := getMonitorEx(hwnd)
	if !ok {
		return Taskbar{}, false
	}
	ml, mt, mr, mb := mon.L, mon.T, mon.R, mon.B

	horizontal := w >= h
	visible := isWindowVisible(hwnd)
	if visible {
		ix := clampSub(r, mr, l, ml)
		iy := clampSub(b, mb, t, mt)
		if horizontal {
			// Taskbar slides almost completely off-screen when auto-hidden.
			visible = float64(ix) > float64(w)*0.5 && iy >= 8
		} else {
			visible = float64(iy) > float64(h)*0.5 && ix >= 8
		}
	}

	// Along the taskbar's long axis: the tray/clock boundary and the start
	// boundary. Horizontal taskbars run left to right, vertical ones top to
	// bottom. tray/start keep their historical names.
	trayEdges := make([]int32, 0, 4)
	for _, clsName := range []string{"TrayNotifyWnd", "ClockButton", "TrayClockWClass"} {
		child := findChildByClass(hwnd, map[string]bool{clsName: true})
		if child == 0 {
			continue
		}
		cr, ok := getRect(child)
		if !ok {
			continue
		}
		if horizontal {
			trayEdges = append(trayEdges, cr.L)
		} else {
			trayEdges = append(trayEdges, cr.T)
		}
	}

	if horizontal {
		center := float64(l) + float64(w)/2.0
		for _, child := range enumChildren(hwnd) {
			if !isWindowVisible(child) {
				continue
			}
			cls := className(child)
			if standardChildClasses[cls] {
				continue
			}
			cr, ok := getRect(child)
			if !ok {
				continue
			}
			cw, ch := cr.R-cr.L, cr.B-cr.T
			if cw < 24 || ch < 12 {
				continue
			}
			// Must sit inside the taskbar band.
			if cr.T < t-2 || cr.B > b+2 {
				continue
			}
			if float64(cr.L) > center {
				trayEdges = append(trayEdges, cr.L)
			}
		}
	}

	trayFallback := false
	var trayAt int32
	if len(trayEdges) > 0 {
		trayAt = trayEdges[0]
		for _, edge := range trayEdges[1:] {
			if edge < trayAt {
				trayAt = edge
			}
		}
		if _, exists := trayCache[hwnd]; !exists {
			trayCacheOrder = append(trayCacheOrder, hwnd)
		}
		trayCache[hwnd] = trayAt
		for len(trayCacheOrder) > trayCacheMax {
			stale := trayCacheOrder[0]
			trayCacheOrder = trayCacheOrder[1:]
			delete(trayCache, stale)
		}
	} else if cached, exists := trayCache[hwnd]; exists && l < cached && cached <= r {
		// Shell flyouts / taskbar activation hide the tray children for a
		// moment. Keep the last real boundary instead of jumping to fallback.
		trayAt = cached
	} else {
		if horizontal {
			trayAt = r - minI32(180, int32(float64(w)*0.25))
		} else {
			trayAt = b - minI32(180, int32(float64(h)*0.25))
		}
		trayFallback = true
	}

	startAt := l
	if !horizontal {
		startAt = t
	}
	if startBtn := findChildByClass(hwnd, map[string]bool{"Start": true}); startBtn != 0 {
		if sr, ok := getRect(startBtn); ok {
			if horizontal {
				startAt = sr.R
			} else {
				startAt = sr.B
			}
		}
	}

	return Taskbar{
		Primary:      primary,
		Hwnd:         uint64(hwnd),
		Device:       device,
		X:            l,
		Y:            t,
		W:            w,
		H:            h,
		Horizontal:   horizontal,
		Visible:      visible,
		Tray:         trayAt,
		TrayFallback: trayFallback,
		Start:        startAt,
		Mon:          Mon{L: ml, T: mt, R: mr, B: mb},
	}, true
}

func collectTaskbars() []Taskbar {
	bars := make([]Taskbar, 0, 2)
	if prim := findWindow("Shell_TrayWnd", ""); prim != 0 {
		if info, ok := taskbarInfo(prim, true); ok {
			bars = append(bars, info)
		}
	}
	// Secondary taskbars: enumerate top-level windows by class.
	secondaryFound = secondaryFound[:0]
	pEnumWindows.Call(cbSecondary, 0)
	for _, hwnd := range secondaryFound {
		if info, ok := taskbarInfo(hwnd, false); ok {
			bars = append(bars, info)
		}
	}
	sort.SliceStable(bars, func(i, j int) bool {
		if bars[i].Mon.L != bars[j].Mon.L {
			return bars[i].Mon.L < bars[j].Mon.L
		}
		return bars[i].Mon.T < bars[j].Mon.T
	})
	return bars
}

// ---------------------------------------------------------------------------
// Fullscreen / shell flyout detection
// ---------------------------------------------------------------------------

var shellFgClasses = map[string]bool{
	"Progman":                        true,
	"WorkerW":                        true,
	"Shell_TrayWnd":                  true,
	"Shell_SecondaryTrayWnd":         true,
	"Windows.UI.Core.CoreWindow":     true,
	"ApplicationManager_DesktopShellWindow": true,
	"MultitaskingViewFrame":          true,
	// Desktop organizer / wallpaper layers that sit on the desktop as borderless
	// full-screen windows (e.g. Tencent Desktop Organizer). They are not
	// fullscreen applications and must never hide the bar.
	"TXMiniSkin":        true,
	"SHELLDLL_DefView":  true,
	"SysListView32":     true,
}

const (
	gwlStyle   = 0xFFFFFFF0 // (uint32)-16
	gwlExStyle = 0xFFFFFFEC // (uint32)-20
	wsCaption  = 0x00C00000
	abmGetState = 0x00000004
	// Extended styles of click-through / non-activatable desktop overlays
	// (e.g. "NVIDIA GeForce Overlay" is a fullscreen layered tool window).
	wsExTransparent = 0x00000020
	wsExNoActivate  = 0x08000000
)

// Shell notification states reported by SHQueryUserNotificationState.
func shellStateIsFullscreen(state int32) bool {
	// QUNS_BUSY, QUNS_RUNNING_D3D_FULL_SCREEN, QUNS_PRESENTATION_MODE
	return state == 2 || state == 3 || state == 4
}

// taskbarAutohide is true when the taskbar is set to auto-hide (ABM_GETSTATE & ABS_AUTOHIDE).
func taskbarAutohide() bool {
	var abd APPBARDATA
	abd.CbSize = uint32(unsafe.Sizeof(abd))
	state, _, _ := pSHAppBarMessage.Call(abmGetState, uintptr(unsafe.Pointer(&abd)))
	return state&0x00000001 != 0
}

// shellFullscreenState returns the shell's own fullscreen/presentation hint, or -1 when unavailable.
func shellFullscreenState() int32 {
	var state int32
	hr, _, _ := pSHQueryUserNotificationState.Call(uintptr(unsafe.Pointer(&state)))
	if int32(hr) == 0 {
		return state
	}
	return -1
}

// isCloaked: UWP / suspended windows keep their rect but are not composited.
func isCloaked(hwnd uintptr) bool {
	var cloaked uint32
	hr, _, _ := pDwmGetWindowAttribute.Call(hwnd, 14, uintptr(unsafe.Pointer(&cloaked)), 4) // DWMWA_CLOAKED
	return int32(hr) == 0 && cloaked != 0
}

func isFullscreenWindow(hwnd uintptr) bool {
	if hwnd == 0 {
		return false
	}
	if shellFgClasses[className(hwnd)] {
		return false
	}
	r, ok := getRect(hwnd)
	if !ok {
		return false
	}
	mon, _, ok := getMonitorEx(hwnd)
	if !ok {
		return false
	}
	l, t, rr, b := r.L, r.T, r.R, r.B
	ml, mt, mr, mb := mon.L, mon.T, mon.R, mon.B
	// Desktop layers may span every monitor (virtual desktop). A real fullscreen
	// application fills one monitor and does not extend far past its edges.
	const tolerance = 16
	if l < ml-tolerance || t < mt-tolerance || rr > mr+tolerance || b > mb+tolerance {
		return false
	}
	if !(l <= ml+1 && t <= mt+1 && rr >= mr-1 && b >= mb-1) {
		return false
	}
	styleRaw, _, _ := pGetWindowLongW.Call(hwnd, gwlStyle)
	style := int32(styleRaw)
	if style&wsCaption == wsCaption {
		// A regular maximized window keeps WS_CAPTION and normally stops at the
		// work area, so it never covers the taskbar. Some apps enter a borderless
		// full-screen mode (e.g. JianyingPro's full-screen preview) while still
		// keeping the caption bit in their style and covering the whole monitor.
		// Only an auto-hide taskbar lets a normal maximized window cover it, so
		// in that case rely on the shell's fullscreen notification state.
		if taskbarAutohide() {
			return shellStateIsFullscreen(shellFullscreenState())
		}
	}
	if isCloaked(hwnd) {
		return false
	}
	return true
}

// otherProcessWindowFullscreen: another visible window of the foreground app
// may be the fullscreen one.
func otherProcessWindowFullscreen(fg uintptr) bool {
	pid := windowPid(fg)
	if pid == 0 {
		return false
	}
	hitPid = pid
	hitFg = fg
	hitFullscreen = false
	pEnumWindows.Call(cbOtherFullscreen, 0)
	return hitFullscreen
}

func isForegroundFullscreen() bool {
	fg, _, _ := pGetForegroundWindow.Call()
	if fg == 0 {
		return false
	}
	if shellFgClasses[className(fg)] {
		return false
	}
	if isFullscreenWindow(fg) {
		return true
	}
	return otherProcessWindowFullscreen(fg)
}

// isBackgroundFullscreenWindow narrows isFullscreenWindow for windows that are
// merely enumerated (not in the foreground): transparent / non-activatable
// overlay widgets also cover the whole monitor but are not fullscreen apps, so
// they must not make the bar hide.
func isBackgroundFullscreenWindow(hwnd uintptr) bool {
	if !isFullscreenWindow(hwnd) {
		return false
	}
	exRaw, _, _ := pGetWindowLongW.Call(hwnd, gwlExStyle)
	ex := int32(exRaw)
	if ex&(wsExTransparent|wsExNoActivate) != 0 {
		return false
	}
	return true
}

// monitorHasFullscreen reports whether any visible top-level window covers the
// given monitor as a fullscreen window, no matter whether it has focus. A
// borderless fullscreen game keeps covering its monitor after the user
// alt-tabs to the other display, and the bar on that monitor must stay hidden.
func monitorHasFullscreen(mon Mon) bool {
	hitMon = mon
	hitMonFull = false
	pEnumWindows.Call(cbFullscreenOnMon, 0)
	return hitMonFull
}

// Shell surfaces that open above the taskbar as their own topmost windows:
// the Start menu, search, quick settings / notification center, tray overflow
// and Task View. While one of them is in front, the bar must not re-assert
// itself on top, or it would cover the flyout.
var shellPopupClasses = map[string]bool{
	"Windows.UI.Core.CoreWindow":     true,
	"XamlExplorerHostIslandWindow":   true,
	"MultitaskingViewFrame":          true,
	"NotifyIconOverflowWindow":       true,
	"TopLevelWindowForOverflowXamlIsland": true,
	"ForegroundStaging":              true,
}

// System flyouts that run in their own shell process on Windows 10/11
// (Start, search, quick settings / notification center).
var popupProcessNames = map[string]bool{
	"startmenuexperiencehost.exe": true,
	"searchhost.exe":              true,
	"searchapp.exe":               true,
	"shellexperiencehost.exe":     true,
}

// Foreground windows owned by explorer.exe that are NOT flyouts: desktop
// layers, the taskbar itself and ordinary File Explorer windows.
var normalExplorerClasses = map[string]bool{
	"CabinetWClass":          true,
	"ExploreWClass":          true,
	"Progman":                true,
	"WorkerW":                true,
	"SHELLDLL_DefView":       true,
	"SysListView32":          true,
	"TXMiniSkin":             true,
	"Shell_TrayWnd":          true,
	"Shell_SecondaryTrayWnd": true,
}

// windowProcessName returns the executable base name (lower-case) owning hwnd, or "" when unknown.
func windowProcessName(hwnd uintptr) string {
	pid := windowPid(hwnd)
	if pid == 0 {
		return ""
	}
	h, _, _ := pOpenProcess.Call(0x1000, 0, uintptr(pid)) // PROCESS_QUERY_LIMITED_INFORMATION
	if h == 0 {
		return ""
	}
	defer pCloseHandle.Call(h)
	var buf [520]uint16
	size := uint32(len(buf))
	ret, _, _ := pQueryFullProcessImageNameW.Call(h, 0, uintptr(unsafe.Pointer(&buf[0])), uintptr(unsafe.Pointer(&size)))
	if ret == 0 {
		return ""
	}
	name := strings.ReplaceAll(syscall.UTF16ToString(buf[:size]), "\\", "/")
	if i := strings.LastIndex(name, "/"); i >= 0 {
		name = name[i+1:]
	}
	return strings.ToLower(name)
}

func shellPopupOpen() bool {
	fg, _, _ := pGetForegroundWindow.Call()
	if fg == 0 {
		return false
	}
	cls := className(fg)
	if shellPopupClasses[cls] {
		return true
	}
	// Windows 11 新壳层：XAML 弹层类名常带 Xaml 前缀或 Windows.UI.* 命名空间。
	if strings.HasPrefix(cls, "Xaml") || strings.HasPrefix(cls, "Windows.UI.") {
		return true
	}
	if normalExplorerClasses[cls] {
		return false
	}
	proc := windowProcessName(fg)
	if popupProcessNames[proc] {
		return true
	}
	// Explorer 承载的托盘展开 / 任务栏右键 / 任务视图等弹层（普通文件夹窗口已在上方排除）。
	if proc == "explorer.exe" {
		return true
	}
	return false
}

func taskbarTheme() string {
	const (
		hkeyCurrentUser = 0x80000001
		keyQueryValue   = 0x0001
	)
	var hkey uintptr
	path, _ := syscall.UTF16PtrFromString(`Software\Microsoft\Windows\CurrentVersion\Themes\Personalize`)
	ret, _, _ := pRegOpenKeyExW.Call(hkeyCurrentUser, ptrArg(path), 0, keyQueryValue, uintptr(unsafe.Pointer(&hkey)))
	if ret != 0 {
		return "dark"
	}
	defer pRegCloseKey.Call(hkey)
	name, _ := syscall.UTF16PtrFromString("SystemUsesLightTheme")
	var typ, data, size uint32 = 0, 0, 4
	ret, _, _ = pRegQueryValueExW.Call(hkey, ptrArg(name), 0, uintptr(unsafe.Pointer(&typ)), uintptr(unsafe.Pointer(&data)), uintptr(unsafe.Pointer(&size)))
	if ret != 0 {
		return "dark"
	}
	if data == 1 {
		return "light"
	}
	return "dark"
}

func leftButtonDown() bool {
	state, _, _ := pGetAsyncKeyState.Call(0x01)
	return state&0x8000 != 0
}

// ---------------------------------------------------------------------------
// Bar z-order guard
//
// The bar is a topmost window sitting inside the taskbar band. Whenever the
// taskbar itself is activated (tray flyout opens/closes, a taskbar button or
// Task Manager launches), Windows moves Shell_TrayWnd above other topmost
// windows for a few frames. Polling at 100 ms is far too slow to repair that,
// so the app passes the bar's HWND and this goroutine re-raises it within a
// frame the moment the taskbar covers it. Anything else on top (Start menu, tray
// flyout, Alt+Tab, fullscreen apps) is left alone.
// ---------------------------------------------------------------------------

const (
	gaRoot             = 2
	swpNoSize          = 0x0001
	swpNoMove          = 0x0002
	swpNoActivate      = 0x0010
	swpNoOwnerZOrder   = 0x0200
	hwndTopmost        = ^uintptr(0) // (HWND)-1
	barGuardIntervalMs = 12
)

var taskbarClasses = map[string]bool{
	"Shell_TrayWnd":          true,
	"Shell_SecondaryTrayWnd": true,
}

func windowFromPoint(x, y int32) uintptr {
	pt := POINT{X: x, Y: y}
	ret, _, _ := pWindowFromPoint.Call(*(*uintptr)(unsafe.Pointer(&pt)))
	return ret
}

func barGuardLoop(initialHwnd uintptr, title string) {
	hwnd := initialHwnd
	for {
		if hwnd == 0 || isWindow(hwnd) == false {
			hwnd = 0
			if title != "" {
				hwnd = findWindow("", title)
			}
		}
		if hwnd != 0 && isWindowVisible(hwnd) {
			if r, ok := getRect(hwnd); ok {
				cx := (r.L + r.R) / 2
				cy := (r.T + r.B) / 2
				top := windowFromPoint(cx, cy)
				var root uintptr
				if top != 0 {
					root, _, _ = pGetAncestor.Call(top, gaRoot)
				}
				if root != 0 && root != hwnd && taskbarClasses[className(root)] {
					pSetWindowPos.Call(hwnd, hwndTopmost, 0, 0, 0, 0, swpNoMove|swpNoSize|swpNoActivate|swpNoOwnerZOrder)
				}
			}
		}
		time.Sleep(barGuardIntervalMs * time.Millisecond)
	}
}

func isWindow(hwnd uintptr) bool {
	if hwnd == 0 {
		return false
	}
	ret, _, _ := pIsWindow.Call(hwnd)
	return ret != 0
}

// ---------------------------------------------------------------------------
// Main loop
// ---------------------------------------------------------------------------

func parseArgs(args []string) (once bool, guardHwnd uintptr, guardTitle string) {
	for _, arg := range args {
		switch {
		case arg == "--once":
			once = true
		case strings.HasPrefix(arg, "--bar-hwnd="):
			if v, err := strconv.ParseUint(strings.TrimPrefix(arg, "--bar-hwnd="), 10, 64); err == nil {
				guardHwnd = uintptr(v)
			}
		case strings.HasPrefix(arg, "--bar-title="):
			guardTitle = strings.TrimPrefix(arg, "--bar-title=")
		}
	}
	return once, guardHwnd, guardTitle
}

func sample(prevTheme string, hasPrev bool) (string, string, bool) {
	bars := collectTaskbars()
	for i := range bars {
		bars[i].Fullscreen = monitorHasFullscreen(bars[i].Mon)
	}
	theme := taskbarTheme()
	payload := Payload{
		Taskbars:   bars,
		FgFull:     isForegroundFullscreen(),
		ShellPopup: shellPopupOpen(),
		Lbutton:    leftButtonDown(),
		Theme:      theme,
	}
	if !hasPrev || theme != prevTheme {
		changed := true
		payload.ThemeChanged = &changed
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return "", theme, false
	}
	return string(raw), theme, true
}

func main() {
	once, guardHwnd, guardTitle := parseArgs(os.Args[1:])
	if !once && (guardHwnd != 0 || guardTitle != "") {
		go barGuardLoop(guardHwnd, guardTitle)
	}
	lastTheme := ""
	hasLastTheme := false
	lastLine := ""
	var lastEmit time.Time
	for {
		line, theme, ok := sample(lastTheme, hasLastTheme)
		if !ok {
			if _, err := os.Stdout.WriteString("{\"error\":true}\n"); err != nil {
				return
			}
		} else {
			now := time.Now()
			if once || line != lastLine || lastEmit.IsZero() || now.Sub(lastEmit) >= time.Second {
				if _, err := os.Stdout.WriteString(line + "\n"); err != nil {
					return
				}
				lastLine = line
				lastEmit = now
			}
			lastTheme = theme
			hasLastTheme = true
			if once {
				return
			}
		}
		time.Sleep(100 * time.Millisecond)
	}
}
