'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseLink, parseAllLinks, platformForHost } = require('../src/link-parser');

test('识别标准 B站视频链接', () => {
  const link = parseLink('https://www.bilibili.com/video/BV1EsUozAE2E/?share_source=copy_web');
  assert.equal(link.platform, 'bilibili');
  assert.equal(link.platformLabel, 'B站');
  assert.equal(link.id, 'BV1EsUozAE2E');
  assert.equal(link.valid, true);
});

test('从 B站分享文案中提取 b23.tv 短链，不吞掉中文', () => {
  const link = parseLink('【测试视频-哔哩哔哩】 https://b23.tv/AbCdEf1 复制此链接，打开哔哩哔哩查看');
  assert.equal(link.platform, 'bilibili');
  assert.equal(link.url, 'https://b23.tv/AbCdEf1');
  assert.equal(link.isShortLink, true);
});

test('从抖音分享文案中提取短链并去除尾部标点', () => {
  const link = parseLink('3.21 复制打开抖音，看看【某作者的作品】 https://v.douyin.com/iAbCdEf/，复制此链接');
  assert.equal(link.platform, 'douyin');
  assert.equal(link.url, 'https://v.douyin.com/iAbCdEf/');
  assert.equal(link.platformLabel, '抖音');
});

test('识别抖音精选页 modal_id 与视频页', () => {
  assert.equal(parseLink('https://www.douyin.com/video/7381234567890123456').id, '7381234567890123456');
  assert.equal(parseLink('https://www.douyin.com/discover?modal_id=7381234567890123456').id, '7381234567890123456');
  assert.equal(parseLink('https://www.douyin.com/note/7381234567890123456').id, '7381234567890123456');
});

test('识别 B站番剧 / av 号链接', () => {
  assert.equal(parseLink('https://www.bilibili.com/video/av170001/').id, 'av170001');
  assert.equal(parseLink('https://www.bilibili.com/bangumi/play/ep123456/').id, 'ep123456');
});

test('拒绝其他站点、伪造域名和普通文本', () => {
  assert.equal(parseLink('https://www.youtube.com/watch?v=abc'), null);
  assert.equal(parseLink('https://bilibili.com.evil.example/video/BV1xx'), null);
  assert.equal(parseLink('https://notbilibili.com/video/BV1xx'), null);
  assert.equal(parseLink('随便一段没有链接的文字'), null);
  assert.equal(parseLink(''), null);
});

test('支持无协议头的域名链接', () => {
  const link = parseLink('复制 b23.tv/Xyz123 查看');
  assert.equal(link.platform, 'bilibili');
  assert.equal(link.url, 'https://b23.tv/Xyz123');
});

test('平台域名匹配支持子域名但不支持后缀拼接', () => {
  assert.equal(platformForHost('m.bilibili.com').id, 'bilibili');
  assert.equal(platformForHost('www.douyin.com').id, 'douyin');
  assert.equal(platformForHost('bilibili.com.example.org'), null);
});

test('一次粘贴多条链接时全部识别并去重', () => {
  const text = [
    '【视频一】 https://www.bilibili.com/video/BV1EsUozAE2E/',
    '复制打开抖音 https://v.douyin.com/iAbCdEf/ 看看',
    '重复链接 https://www.bilibili.com/video/BV1EsUozAE2E/',
    '无关站点 https://www.youtube.com/watch?v=abc',
  ].join('\n');
  const links = parseAllLinks(text);
  assert.equal(links.length, 2);
  assert.equal(links[0].platform, 'bilibili');
  assert.equal(links[1].platform, 'douyin');
  assert.equal(parseAllLinks('没有链接').length, 0);
});
