'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeVersion,
  compareVersions,
  isNewerVersion,
  normalizeRepo,
  manifestUrlForRepo,
  parseManifest,
} = require('../src/updater');

const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);

function manifest(overrides = {}) {
  return {
    version: '0.3.9',
    notes: '新增自动更新',
    minPatchVersion: '0.3.8',
    patch: { url: 'https://github.com/me/tielian/releases/download/v0.3.9/app-0.3.9.asar', size: 2048, sha256: SHA_A },
    full: { url: 'https://github.com/me/tielian/releases/download/v0.3.8/tielian-0.3.8-full.zip', size: 999, sha256: SHA_B },
    ...overrides,
  };
}

test('版本号规范化与比较', () => {
  assert.deepEqual(normalizeVersion('v0.3.9'), { core: [0, 3, 9], pre: '' });
  assert.equal(normalizeVersion('abc'), null);
  assert.equal(compareVersions('0.3.9', '0.3.8'), 1);
  assert.equal(compareVersions('v0.3.8', '0.3.8'), 0);
  assert.equal(compareVersions('0.3.10', '0.3.9'), 1);
  assert.equal(compareVersions('0.4.0', '0.3.99'), 1);
  assert.equal(compareVersions('0.3.9-beta', '0.3.9'), -1);
  assert.equal(isNewerVersion('0.3.9', '0.3.8'), true);
  assert.equal(isNewerVersion('0.3.8', '0.3.8'), false);
  assert.equal(isNewerVersion('0.3.7', '0.3.8'), false);
});

test('GitHub 仓库格式校验与规范化', () => {
  assert.equal(normalizeRepo('me/tielian'), 'me/tielian');
  assert.equal(normalizeRepo('https://github.com/me/tielian'), 'me/tielian');
  assert.equal(normalizeRepo('https://github.com/me/tielian.git'), 'me/tielian');
  assert.equal(normalizeRepo('git@github.com:me/tielian.git'), 'me/tielian');
  assert.equal(normalizeRepo(''), '');
  assert.equal(normalizeRepo('not a repo'), null);
  assert.equal(normalizeRepo('onlyowner'), null);
  assert.equal(normalizeRepo('a/b/c'), null);
  assert.equal(manifestUrlForRepo('me/tielian'), 'https://github.com/me/tielian/releases/latest/download/latest.json');
  assert.equal(manifestUrlForRepo('bad'), '');
});

test('解析更新清单并按当前版本选择补丁或全量包', () => {
  const fromPatchable = parseManifest(manifest(), '0.3.8');
  assert.equal(fromPatchable.version, '0.3.9');
  assert.equal(fromPatchable.newer, true);
  assert.equal(fromPatchable.mode, 'patch');
  assert.equal(fromPatchable.asset.sha256, SHA_A);
  assert.equal(fromPatchable.notes, '新增自动更新');

  const fromOld = parseManifest(manifest(), '0.3.7');
  assert.equal(fromOld.mode, 'full');
  assert.equal(fromOld.asset.sha256, SHA_B);

  const noFull = parseManifest(manifest({ full: null }), '0.3.7');
  assert.equal(noFull.mode, 'none');
  assert.equal(noFull.asset, null);

  const patchOnly = parseManifest(manifest({ full: null, minPatchVersion: '' }), '0.3.0');
  assert.equal(patchOnly.mode, 'patch');
});

test('更新清单异常输入返回 null', () => {
  assert.equal(parseManifest('not json', '0.3.8'), null);
  assert.equal(parseManifest(null, '0.3.8'), null);
  assert.equal(parseManifest(manifest({ version: 'latest' }), '0.3.8'), null);
  assert.equal(parseManifest(manifest({ patch: null, full: null }), '0.3.8'), null);
  assert.equal(parseManifest(manifest({ patch: { url: 'ftp://x/a.asar', sha256: SHA_A, size: 1 } }), '0.3.8').mode, 'full');
  assert.equal(parseManifest(manifest({ patch: { url: 'https://x/a.asar', sha256: 'short', size: 1 } }), '0.3.8').mode, 'full');
});
