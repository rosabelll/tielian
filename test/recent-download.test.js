'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DownloadManager, RECENT_DOWNLOAD_WINDOW_MS } = require('../src/downloader');

const SRC = path.join(__dirname, '..', 'src');
const rendererSource = fs.readFileSync(path.join(SRC, 'renderer.js'), 'utf8');
const barSource = fs.readFileSync(path.join(SRC, 'bar-renderer.js'), 'utf8');
const mainSource = fs.readFileSync(path.join(SRC, 'main.js'), 'utf8');

function makeManager(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tielian-recent-'));
  const downloads = path.join(tmp, 'downloads');
  fs.mkdirSync(downloads, { recursive: true });
  const manager = new DownloadManager({
    binDir: path.join(tmp, 'bin'),
    stateFile: path.join(tmp, 'tasks.json'),
    getSettings: () => ({ downloadDir: downloads, quality: '1080p' }),
  });
  // 只验证入队判定，不真正启动下载进程。
  manager._schedule = () => {};
  t.after(() => {
    try { manager.shutdown(); } catch { /* ignore */ }
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  return { manager, tmp };
}

test('刚刚下载完成的同一链接再次入队时被跳过', (t) => {
  const { manager, tmp } = makeManager(t);
  const url = 'https://www.bilibili.com/video/BVrecent1';
  const first = manager.addTask({ url, title: '刚下载的视频' });
  assert.equal(first.ok, true);
  assert.equal(first.skippedRecent, undefined);

  const file = path.join(tmp, 'downloads', '视频.mp4');
  fs.writeFileSync(file, 'x');
  const task = manager.tasks[0];
  task.status = 'done';
  task.finishedAt = Date.now();
  task.filePath = file;

  const again = manager.addTask({ url, title: '待解析视频' });
  assert.equal(again.ok, true);
  assert.equal(again.skippedRecent, true);
  assert.equal(again.duplicate, false);
  assert.equal(again.task.id, task.id);
  assert.equal(manager.tasks.length, 1, '不应新增重复任务');

  // 另一个链接不受影响
  const other = manager.addTask({ url: 'https://www.bilibili.com/video/BVother9', title: '另一个视频' });
  assert.equal(other.ok, true);
  assert.equal(other.skippedRecent, undefined);
  assert.equal(manager.tasks.length, 2);

  // 显式「再次下载」允许绕过“刚刚下载过”的判断
  const forced = manager.addTask({ url, title: '再次下载', allowRecent: true });
  assert.equal(forced.ok, true);
  assert.equal(forced.skippedRecent, undefined);
  assert.equal(manager.tasks.length, 3);
});

test('超过时间窗口或文件已被移除后允许重新下载', (t) => {
  const { manager, tmp } = makeManager(t);
  const url = 'https://www.bilibili.com/video/BVrecent2';
  manager.addTask({ url, title: '刚下载的视频' });
  const file = path.join(tmp, 'downloads', '视频2.mp4');
  fs.writeFileSync(file, 'x');
  const task = manager.tasks[0];
  task.status = 'done';
  task.finishedAt = Date.now();
  task.filePath = file;

  // 超过 10 分钟窗口
  assert.equal(manager.findRecentDownload(url, Date.now() + RECENT_DOWNLOAD_WINDOW_MS + 1), null);
  assert.ok(manager.findRecentDownload(url, Date.now() + RECENT_DOWNLOAD_WINDOW_MS - 1000));

  // 文件被删除后即使还在窗口内也允许重新下载
  fs.unlinkSync(file);
  const again = manager.addTask({ url, title: '重新下载' });
  assert.equal(again.ok, true);
  assert.equal(again.skippedRecent, undefined);
  assert.equal(manager.tasks.length, 2);
});

test('输入条与面板对“刚刚已下载”给出明确提示而不是加入队列', () => {
  assert.match(barSource, /result\.skippedRecent/);
  assert.match(barSource, /刚刚已下载过/);
  assert.match(barSource, /跳过 \$\{recent\} 个刚下载的/);
  assert.match(rendererSource, /result\.skippedRecent[\s\S]{0,130}刚刚已经下载过了/);
  assert.match(rendererSource, /剪贴板里的视频刚刚已经下载过了/);
  assert.match(mainSource, /if \(result && result\.ok && result\.added > 0\) added \+= result\.added/);
  // 仅「再次下载」显式绕过
  assert.match(mainSource, /ipcMain\.handle\('task:redownload'[\s\S]{0,520}allowRecent: true/);
});
