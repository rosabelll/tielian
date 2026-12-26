'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('主面板位置与任务栏输入条完全解绑', () => {
  const main = read('src/main.js');
  assert.ok(!main.includes('computePanelPosition'), '主面板不应再按输入条位置计算坐标');
  const fn = main.slice(main.indexOf('function positionWindow()'), main.indexOf('function savePanelPosition()'));
  assert.ok(fn.includes('function positionWindow()'), '缺少面板定位函数');
  assert.ok(!fn.includes('barWindow'), '面板定位不应读取输入条窗口');
  assert.match(fn, /savedPanelPosition\(width, height\) \|\| fallbackPanelPosition\(width, height\)/);
  // 拖动输入条 / 切换输入条显示器不再带动主面板
  const setBar = main.slice(main.indexOf('function setBarDisplay('), main.indexOf('function startMainDrag('));
  assert.ok(!setBar.includes('positionWindow'), '切换输入条显示器不应移动主面板');
  const endBar = main.slice(main.indexOf('function endBarDrag()'), main.indexOf('function pasteFromBarMenu()'));
  assert.ok(!endBar.includes('positionWindow'), '拖动输入条结束不应移动主面板');
  const savePatch = main.slice(main.indexOf('if (patch.barDisplayId !== undefined || patch.barWidth !== undefined) {'));
  assert.ok(!savePatch.slice(0, 160).includes('positionWindow'), '修改输入条宽度/显示器不应移动主面板');
});

test('拖动主面板后记住位置并跨重启生效', () => {
  const main = read('src/main.js');
  assert.match(main, /panelX: null,\s*\n\s*panelY: null,/, '默认设置应包含未拖动的面板位置');
  assert.match(main, /const panelX = raw\.panelX === null[\s\S]{0,420}merged\.panelY = Math\.round\(panelY\)/, '加载设置时应读取保存的面板位置');
  const endDrag = main.slice(main.indexOf('function endMainDrag()'), main.indexOf('function startBarDrag('));
  assert.match(endDrag, /const wasDragging = Boolean\(mainDrag\)/, 'endMainDrag 应区分是否真的拖动过');
  assert.match(endDrag, /if \(wasDragging\) savePanelPosition\(\)/, '拖动结束时保存面板位置');
  const save = main.slice(main.indexOf('function savePanelPosition()'), main.indexOf('function listDisplays()'));
  assert.match(save, /settings = \{ \.\.\.settings, panelX: x, panelY: y \}/, '保存面板坐标到设置');
  assert.match(save, /persistSettings\(\)/, '面板位置应写入 settings.json 跨重启保留');
  // 隐藏/重新打开不再重置位置
  assert.ok(!main.includes('mainPanelMoved'), '不应再保留每次隐藏就重置面板位置的标记');
  const fn = main.slice(main.indexOf('function positionWindow()'), main.indexOf('function savePanelPosition()'));
  assert.match(fn, /x !== pos\.x \|\| y !== pos\.y/, '位置未变化时不做多余移动');
  assert.match(main, /function fallbackPanelPosition\(width, height\) \{[\s\S]*?resolveTargetDisplay\(\)[\s\S]*?defaultPanelPosition\(/, '首次使用按设置里的显示器选项回退右下角');
});

test('保存的位置失效时回退右下角，切换目标显示器时清空记忆位置', () => {
  const main = read('src/main.js');
  const saved = main.slice(main.indexOf('function savedPanelPosition('), main.indexOf('function fallbackPanelPosition('));
  assert.match(saved, /resolvePanelWorkArea\(/, '应判断保存位置是否仍落在某块屏幕工作区内');
  assert.match(saved, /clampPanelToWorkArea\(/, '保存位置应夹回屏幕工作区');
  assert.match(saved, /workAreas = allDisplays\(\)\.map\(\(display\) => display\.workArea\)/, '应在所有显示器工作区内判断');
  assert.match(main, /if \(target !== String\(settings\.displayTarget \|\| 'auto'\)\) \{[\s\S]{0,260}next\.panelX = null;[\s\S]{0,80}next\.panelY = null;/, '切换目标显示器时清空记忆位置，回到新屏幕右下角');
});
