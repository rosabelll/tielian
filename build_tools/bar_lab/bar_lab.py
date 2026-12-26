#!/usr/bin/env python
"""贴链一下 · 任务栏输入条视觉基线工具（bar_lab）

用途
----
在不启动 Electron 的前提下，用 Playwright(msedge) 打开真实的 src/bar.html，
通过桩注入驱动 5 套皮肤 × 6 个状态 × 深/浅主题 × 常规/窄宽度，截图并与基线逐像素对比。
改样式、改状态机前后各跑一次，确认「重构不改外观」或「改动只出现在预期位置」。

用法（需要带 playwright / pillow / numpy 的 Python 环境）
------------------------------------------------------
  python build_tools/bar_lab/bar_lab.py update   # 重新生成基线（仅在确认改动符合预期后使用）
  python build_tools/bar_lab/bar_lab.py check    # 渲染并与基线对比，有意外差异时退出码为 1
  python build_tools/bar_lab/bar_lab.py check --only idle,downloading   # 只校验部分状态
  python build_tools/bar_lab/bar_lab.py check --tolerance 0.003          # 自定义差异像素阈值（默认 0.003 即 0.3%）

说明
----
- 截图前会注入 `animation: none; transition: none`，因此结果只反映静态外观，
  不受脉冲/流光等无限动画相位与弹簧过渡中间帧的影响，适合逐像素回归。
- 动画节奏、弹性和拖动反馈不在这里验证，用真机录屏或另写的逐帧脚本核对。
- 桩注入的 `window.tielian` 只覆盖 bar-renderer 实际用到的接口，不依赖 Electron。
"""
from __future__ import annotations

import argparse
import pathlib
import shutil
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
BAR_URL = (ROOT / "src" / "bar.html").resolve().as_uri()
BASELINE_DIR = pathlib.Path(__file__).resolve().parent / "baseline"
SHOT_DIR = ROOT / "build" / "bar_lab"
WINDOW_HEIGHT = 40

SKINS = ["liquid", "fluent", "minimal", "vivid", "gauge"]
THEMES = ["dark", "light"]

STATES = {
    "idle": {
        "kind": "idle", "label": "", "percent": 0, "title": "", "detail": "", "platform": "bilibili",
    },
    "downloading": {
        "kind": "downloading", "label": "37%", "percent": 37,
        "title": "测试视频标题", "detail": "1080P · 2.1 MB/s · 剩余 00:42", "platform": "bilibili",
    },
    "queue": {
        "kind": "downloading", "label": "62%", "percent": 62, "queueCount": 3,
        "title": "测试视频标题", "detail": "1080P · 3.4 MB/s · 剩余 00:18", "platform": "bilibili",
    },
    "done": {
        "kind": "done", "label": "已完成", "percent": 100,
        "title": "测试视频标题", "detail": "已保存到本地", "platform": "bilibili",
    },
    "error": {
        "kind": "error", "label": "失败", "percent": 0,
        "title": "测试视频标题", "detail": "网络连接中断", "platform": "bilibili",
    },
    "cooling": {
        "kind": "cooling", "label": "03:20", "percent": 0,
        "title": "平台风控冷却中", "detail": "平台风控 · 队列自动暂停", "platform": "douyin",
    },
}

# (宽度, 状态列表)：常规宽度跑全状态，窄宽度只跑最能暴露挤压问题的 3 个状态
WIDTH_MATRIX = [
    (300, ["idle", "downloading", "queue", "done", "error", "cooling"]),
    (180, ["idle", "downloading", "queue"]),
]

INIT_SCRIPT = r"""
window.tielian = {
  barBootstrap: async () => ({
    settings: { barSkin: 'liquid', barClickDownload: true, barSound: true },
    status: { kind: 'idle', label: '', percent: 0, title: '', detail: '', platform: 'bilibili' },
    theme: 'dark',
    update: null,
  }),
  onBarStatus: cb => { window.__emitStatus = cb; },
  onBarTheme: cb => { window.__emitTheme = cb; },
  onBarDragFinished: () => {},
  onUpdateState: () => {},
  onSettingsChanged: cb => { window.__emitSettings = cb; },
  parseAllLinks: async () => [],
  readClipboard: async () => '',
  addLink: async () => ({ ok: true }),
  barOpenPanel: async () => ({ ok: true }),
  barOpenPanelWithText: () => {},
  barContextMenu: () => {},
  barDragStart: async () => ({ ok: true }),
  barDragEnd: async () => ({ ok: true }),
};
"""

FREEZE_CSS = """
*, *::before, *::after {
  animation: none !important;
  transition: none !important;
  caret-color: transparent !important;
}
html, body { margin: 0; height: 40px; overflow: hidden; }
"""


def scenarios(only=None):
    for width, states in WIDTH_MATRIX:
        for skin in SKINS:
            for theme in THEMES:
                for state in states:
                    if only and state not in only:
                        continue
                    name = f"{skin}-{state}-{theme}-w{width}.png"
                    yield {"name": name, "width": width, "skin": skin, "theme": theme, "state": state}


def render(out_dir: pathlib.Path, only=None):
    from playwright.sync_api import sync_playwright

    out_dir.mkdir(parents=True, exist_ok=True)
    items = list(scenarios(only))
    with sync_playwright() as p:
        browser = p.chromium.launch(channel="msedge")
        page = browser.new_page(viewport={"width": 300, "height": WINDOW_HEIGHT}, device_scale_factor=2)
        page.add_init_script(INIT_SCRIPT)
        page.goto(BAR_URL)
        page.wait_for_timeout(250)
        page.add_style_tag(content=FREEZE_CSS)
        current = {"skin": None, "theme": None, "width": None, "state": None}
        for item in items:
            if current["width"] != item["width"]:
                page.set_viewport_size({"width": item["width"], "height": WINDOW_HEIGHT})
                current["width"] = item["width"]
            if current["skin"] != item["skin"]:
                page.evaluate("s => window.__emitSettings({ barSkin: s })", item["skin"])
                current["skin"] = item["skin"]
            if current["theme"] != item["theme"]:
                page.evaluate("t => window.__emitTheme(t)", item["theme"])
                page.evaluate(
                    "t => { const b = document.body; b.style.background = (t === 'light' ? '#f0f0f0' : '#202020'); }",
                    item["theme"],
                )
                current["theme"] = item["theme"]
            if current["state"] != item["state"]:
                page.evaluate("s => window.__emitStatus(s)", STATES[item["state"]])
                current["state"] = item["state"]
            page.evaluate("() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))")
            page.screenshot(path=str(out_dir / item["name"]))
        browser.close()
    return len(items)


def compare(out_dir: pathlib.Path, baseline_dir: pathlib.Path, tolerance=0.003, only=None):
    import numpy as np
    from PIL import Image

    failures = []
    checked = 0
    for item in scenarios(only):
        name = item["name"]
        base_path = baseline_dir / name
        cur_path = out_dir / name
        if not base_path.exists():
            failures.append((name, "缺少基线"))
            continue
        if not cur_path.exists():
            failures.append((name, "未生成当前截图"))
            continue
        checked += 1
        a = np.asarray(Image.open(base_path).convert("RGB"), dtype=np.int16)
        b = np.asarray(Image.open(cur_path).convert("RGB"), dtype=np.int16)
        if a.shape != b.shape:
            failures.append((name, f"尺寸不同 {a.shape} != {b.shape}"))
            continue
        diff = np.abs(a - b)
        changed = (diff.max(axis=2) > 8)
        ratio = float(changed.mean())
        mean = float(diff.mean())
        if ratio > tolerance or mean > 1.5:
            failures.append((name, f"变化像素 {ratio * 100:.2f}%（平均差 {mean:.2f}）"))
    return checked, failures


def main():
    parser = argparse.ArgumentParser(description="贴链一下输入条视觉基线工具")
    sub = parser.add_subparsers(dest="cmd")
    p_update = sub.add_parser("update", help="重写基线截图")
    p_check = sub.add_parser("check", help="渲染并与基线对比")
    for sp in (p_update, p_check):
        sp.add_argument("--only", default="", help="逗号分隔的状态名，例如 idle,downloading")
    p_check.add_argument("--tolerance", type=float, default=0.003, help="允许的变化像素比例，默认 0.003")
    args = parser.parse_args()
    only = [s.strip() for s in (args.only or "").split(",") if s.strip()] or None
    if only:
        unknown = [s for s in only if s not in STATES]
        if unknown:
            parser.error(f"未知状态: {', '.join(unknown)}")

    if args.cmd == "update":
        target = BASELINE_DIR
        if target.exists() and not only:
            shutil.rmtree(target)
        count = render(target, only)
        print(f"[bar_lab] 已写入基线 {count} 张 -> {target}")
        return 0

    out_dir = SHOT_DIR / "current"
    if out_dir.exists():
        shutil.rmtree(out_dir)
    count = render(out_dir, only)
    checked, failures = compare(out_dir, BASELINE_DIR, args.tolerance, only)
    print(f"[bar_lab] 生成 {count} 张，对比 {checked} 张，差异 {len(failures)} 张")
    for name, reason in failures:
        print(f"  DIFF {name}: {reason}")
    if failures:
        print(f"[bar_lab] 当前截图保留在 {out_dir}，基线在 {BASELINE_DIR}")
        return 1
    print("[bar_lab] 全部一致")
    return 0


if __name__ == "__main__":
    sys.exit(main())
