'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  platformForUrl,
  serializeNetscape,
  writeNetscapeFile,
  parseSetCookie,
  cookieHeaderFromList,
} = require('../src/cookie-store');
const { parseCookieArgs, DownloadManager } = require('../src/downloader');

test('按链接识别平台', () => {
  assert.equal(platformForUrl('https://www.bilibili.com/video/BV1xx'), 'bilibili');
  assert.equal(platformForUrl('https://b23.tv/abc'), 'bilibili');
  assert.equal(platformForUrl('https://www.douyin.com/video/123'), 'douyin');
  assert.equal(platformForUrl('https://v.douyin.com/abc/'), 'douyin');
  assert.equal(platformForUrl('https://www.iesdouyin.com/share/video/1'), 'douyin');
  assert.equal(platformForUrl('https://example.com/video'), '');
  assert.equal(platformForUrl('not a url'), '');
});

test('解析 Set-Cookie 并组成请求头', () => {
  const cookie = parseSetCookie('SESSDATA=abc%2Cdef; Path=/; Domain=.bilibili.com; Expires=Wed, 21 Oct 2027 07:28:00 GMT; HttpOnly; Secure', '.bilibili.com');
  assert.equal(cookie.name, 'SESSDATA');
  assert.equal(cookie.value, 'abc%2Cdef');
  assert.equal(cookie.domain, '.bilibili.com');
  assert.equal(cookie.httpOnly, true);
  assert.equal(cookie.secure, true);
  assert.ok(cookie.expirationDate > 1700000000);

  const maxAge = parseSetCookie('bili_jct=xyz; Max-Age=3600; Domain=.bilibili.com', '.bilibili.com');
  assert.equal(maxAge.httpOnly, false);
  assert.ok(maxAge.expirationDate > Math.floor(Date.now() / 1000));
  assert.equal(cookieHeaderFromList([cookie, maxAge]), 'SESSDATA=abc%2Cdef; bili_jct=xyz');
  assert.equal(parseSetCookie('invalid', '.bilibili.com'), null);
});

test('生成 Netscape cookies.txt 并写入文件', (t) => {
  const cookies = [
    { name: 'SESSDATA', value: 'sess=1', domain: '.bilibili.com', path: '/', secure: true, httpOnly: true, expirationDate: 1800000000.7 },
    { name: 'bili_jct', value: 'token', domain: '.bilibili.com', path: '/', secure: false, httpOnly: false, expirationDate: 0 },
    { name: 'SESSDATA', value: 'sess=2', domain: '.bilibili.com', path: '/', secure: true, httpOnly: true, expirationDate: 1800000000 },
    { name: 'sessionid', value: 'sid', domain: '.douyin.com', path: '/', secure: true, httpOnly: true, expirationDate: 1800000000 },
    { name: 'bad\tname', value: 'x', domain: '.douyin.com', path: '/', secure: false, httpOnly: false, expirationDate: 0 },
  ];
  const text = serializeNetscape(cookies);
  const lines = text.trim().split('\n');
  assert.equal(lines[0], '# Netscape HTTP Cookie File');
  const biliLines = lines.filter((line) => line.includes('.bilibili.com'));
  assert.equal(biliLines.length, 2, '同一 domain/path/name 应去重');
  assert.ok(text.includes('#HttpOnly_.bilibili.com\tTRUE\t/\tTRUE\t1800000000\tSESSDATA\tsess=2'));
  assert.ok(text.includes('.bilibili.com\tTRUE\t/\tFALSE\t0\tbili_jct\ttoken'));
  assert.ok(text.includes('#HttpOnly_.douyin.com\tTRUE\t/\tTRUE\t1800000000\tsessionid\tsid'));
  assert.ok(text.includes('bad name'));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tielian-cookie-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } });
  const file = path.join(dir, 'bilibili.txt');
  writeNetscapeFile(file, cookies);
  assert.equal(fs.readFileSync(file, 'utf8'), text);
});

test('account 模式按链接平台选择 cookies 文件', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tielian-cookie-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } });
  const file = path.join(dir, 'bilibili.txt');
  fs.writeFileSync(file, '# Netscape HTTP Cookie File\n', 'utf8');
  const resolver = (url) => (platformForUrl(url) === 'bilibili' ? file : '');

  assert.deepEqual(parseCookieArgs({ cookiesMode: 'account' }, 'https://www.bilibili.com/video/BV1xx', resolver), ['--cookies', file]);
  assert.deepEqual(parseCookieArgs({ cookiesMode: 'account' }, 'https://www.douyin.com/video/1', resolver), []);
  assert.deepEqual(parseCookieArgs({ cookiesMode: 'account' }, 'https://www.bilibili.com/video/BV1xx', () => path.join(dir, 'missing.txt')), []);
  assert.deepEqual(parseCookieArgs({ cookiesMode: 'none' }, 'https://www.bilibili.com/video/BV1xx', resolver), []);
  // 未显式指定模式时默认使用扫码登录账号
  assert.deepEqual(parseCookieArgs({}, 'https://www.bilibili.com/video/BV1xx', resolver), ['--cookies', file]);
});

test('下载内核在 account 模式下只给对应平台附带 cookies 文件', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tielian-cookie-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } });
  const file = path.join(dir, 'bilibili.txt');
  writeNetscapeFile(file, [
    { name: 'SESSDATA', value: 'fake', domain: '.bilibili.com', path: '/', secure: true, httpOnly: true, expirationDate: 1800000000 },
  ]);
  const manager = new DownloadManager({
    binDir: dir,
    stateFile: path.join(dir, 'tasks.json'),
    getSettings: () => ({ quality: '1080p', cookiesMode: 'account', downloadDir: dir }),
    cookieFileForUrl: (url) => (platformForUrl(url) === 'bilibili' ? file : ''),
  });
  const biliArgs = manager._buildArgs({ url: 'https://www.bilibili.com/video/BV1xx', quality: '1080p', downloadDir: dir });
  assert.ok(biliArgs.includes('--cookies'));
  assert.equal(biliArgs[biliArgs.indexOf('--cookies') + 1], file);
  const douyinArgs = manager._buildArgs({ url: 'https://www.douyin.com/video/1', quality: '1080p', downloadDir: dir });
  assert.ok(!douyinArgs.includes('--cookies'));
  assert.ok(!douyinArgs.some((arg) => String(arg).includes('--cookies-from-browser')));
  // 抖音任务在拿到分享页信息后通过 --load-info-json 下载，而不是直接把 URL 交给 yt-dlp
  const withInfo = manager._buildArgs({ url: 'https://www.douyin.com/video/1', quality: '1080p', downloadDir: dir }, path.join(dir, 'dy.json'));
  assert.ok(withInfo.includes('--load-info-json'));
  assert.equal(withInfo[withInfo.indexOf('--load-info-json') + 1], path.join(dir, 'dy.json'));
  assert.ok(!withInfo.includes('--'));
});
