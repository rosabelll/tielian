const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('托盘右键菜单提供直达设置的选项且按习惯排序、不再保留检查更新', () => {
  const main = read('src/main.js');
  const fn = main.slice(main.indexOf('function rebuildTrayMenu()'), main.indexOf('function createTray()'));
  assert.ok(fn.includes('function rebuildTrayMenu()'), '缺少托盘菜单构建函数');
  const at = (needle) => fn.indexOf(needle);
  const labels = ['从剪贴板识别', '`打开${APP_DISPLAY_NAME}`', '打开下载文件夹', '设置…', '`退出${APP_DISPLAY_NAME}`'];
  const order = labels.map(at);
  for (let i = 0; i < order.length; i += 1) {
    assert.ok(order[i] >= 0, `托盘菜单缺少：${labels[i]}`);
    if (i > 0) assert.ok(order[i] > order[i - 1], '托盘菜单顺序不符合：从剪贴板识别 → 打开贴链一下 → 打开文件夹 → 设置 → 退出');
  }
  assert.ok(!fn.includes('updateMenuItems'), '托盘菜单不应再出现检查更新项');
  assert.ok(!fn.includes('检查更新'), '托盘菜单不应再出现检查更新项');
  assert.match(main, /function openSettingsWindow\(trigger = 'settings'\) \{[\s\S]*?webContents\.send\('ui:open-settings'\)/);
});

test('更新仓库为内置只读展示，不能从设置页或设置补丁修改', () => {
  const index = read('src/index.html');
  const renderer = read('src/renderer.js');
  const main = read('src/main.js');
  assert.ok(!index.includes('id="settingsUpdateRepo"'), '设置页不应再出现可编辑的仓库输入框');
  assert.ok(index.includes('id="settingsUpdateRepoLabel"'), '设置页应只读展示仓库地址');
  assert.match(index, /settingsUpdateRepoLabel[\s\S]{0,120}内置/);
  assert.ok(!renderer.includes('updateRepo: raw'), '渲染脚本不应提交仓库修改');
  assert.ok(!renderer.includes('settingsUpdateRepo) '), '渲染脚本不应再绑定仓库输入框事件');
  assert.match(main, /merged\.updateRepo = BUILTIN_UPDATE_REPO/, '加载设置时应忽略 settings.json 中的旧仓库值');
  assert.match(main, /patch\.updateRepo !== undefined[\s\S]{0,160}更新仓库由软件内置，不能修改/, '保存设置补丁应拒绝修改仓库');
  assert.match(main, /getRepo: \(\) => BUILTIN_UPDATE_REPO/, '更新服务应始终使用内置仓库');
});

test('托盘与程序图标使用新版图标资源', () => {
  const main = read('src/main.js');
  for (const name of ['icon.png', 'icon.ico', 'tray.png', 'tray.ico']) {
    const file = path.join(root, 'assets', name);
    assert.ok(fs.existsSync(file), `缺少图标文件 assets/${name}`);
    assert.ok(fs.statSync(file).size > 0, `图标文件为空 assets/${name}`);
  }
  assert.match(main, /TRAY_ICON_PATH = path\.join\(__dirname, '\.\.', 'assets', 'tray\.ico'\)/);
});
