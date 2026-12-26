'use strict';

// 进程级单实例锁：Electron 自带的 requestSingleInstanceLock 只在同一 userData
// 目录内生效；这里再加一层本机回环端口握手，即使用户把程序复制到不同文件夹、
// 或新旧版本目录并存，也只会有一个实例真正运行，重复启动会唤出已运行的面板。

const http = require('node:http');
const os = require('node:os');

const APP_MARK = 'tielian-instance';
const PORT_BASE = 40000;
const PORT_SPAN = 640;
const PORT_COUNT = 12;

function userHash() {
  try {
    const name = os.userInfo().username || process.env.USERNAME || 'user';
    let hash = 2166136261;
    const lower = String(name).toLowerCase();
    for (let i = 0; i < lower.length; i += 1) {
      hash ^= lower.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
  } catch {
    return 0;
  }
}

function candidatePorts(options = {}) {
  // 默认 40000 ~ 47679（位于 49152 起的系统动态端口段之外）；开发版传入 30000 起，
  // 与正式版的端口段不重叠，可与正式版同时运行互不干扰。
  const baseSeed = Number.isFinite(Number(options.portBase)) ? Number(options.portBase) : PORT_BASE;
  const base = baseSeed + (userHash() % PORT_SPAN) * PORT_COUNT;
  const ports = [];
  for (let i = 0; i < PORT_COUNT; i += 1) ports.push(base + i);
  return ports;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function request(port, method, route, body, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    let req = null;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    try {
      req = http.request({
        host: '127.0.0.1',
        port,
        method,
        path: route,
        timeout: timeoutMs || 500,
        headers: body
          ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
          : undefined,
      }, (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { if (data.length < 2048) data += chunk; });
        res.on('end', () => finish({ ok: true, status: res.statusCode, body: data }));
        res.on('error', () => finish({ ok: false, status: 0, body: '', error: 'RESPONSE_ERROR' }));
      });
      req.on('timeout', () => {
        req.destroy();
        finish({ ok: false, status: 0, body: '', error: 'ETIMEDOUT' });
      });
      req.on('error', (error) => finish({ ok: false, status: 0, body: '', error: (error && error.code) || 'ERROR' }));
      if (body) req.write(body);
      req.end();
    } catch (error) {
      finish({ ok: false, status: 0, body: '', error: (error && error.code) || 'ERROR' });
    }
  });
}

function isOurApp(probe, mark = APP_MARK) {
  if (!probe || !probe.ok || probe.status !== 200) return false;
  try {
    return JSON.parse(probe.body).app === mark;
  } catch {
    return false;
  }
}

function createInstanceServer(onActivate, mark = APP_MARK) {
  return http.createServer((req, res) => {
    const route = String(req.url || '/').split('?')[0];
    if (req.method === 'GET' && route === '/ping') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ app: mark, pid: process.pid }));
      return;
    }
    if (req.method === 'POST' && route === '/activate') {
      let raw = '';
      req.setEncoding('utf8');
      req.on('data', (chunk) => { if (raw.length < 4096) raw += chunk; });
      req.on('end', () => {
        let payload = {};
        try { payload = raw ? JSON.parse(raw) : {}; } catch { payload = {}; }
        try {
          if (typeof onActivate === 'function') {
            onActivate(payload && typeof payload === 'object' ? payload : {});
          }
        } catch { /* 通知已有实例失败不影响应答 */ }
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true }));
      });
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('not found');
  });
}

function listenOn(server, port) {
  return new Promise((resolve) => {
    const onError = (error) => {
      server.removeListener('listening', onListening);
      resolve({ ok: false, code: (error && error.code) || 'ERROR' });
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolve({ ok: true });
    };
    server.once('error', onError);
    server.once('listening', onListening);
    try {
      server.listen({ port, host: '127.0.0.1', exclusive: true });
    } catch (error) {
      server.removeListener('error', onError);
      server.removeListener('listening', onListening);
      resolve({ ok: false, code: (error && error.code) || 'ERROR' });
    }
  });
}

async function probeWithRetry(port, attempts, delayMs, mark = APP_MARK) {
  for (let i = 0; i < attempts; i += 1) {
    const probe = await request(port, 'GET', '/ping', null, 300);
    if (isOurApp(probe, mark)) return true;
    if (probe && probe.ok) return false; // 端口被其它程序占用
    if (i < attempts - 1) await delay(delayMs);
  }
  return false;
}

async function notifyActivation(port, link) {
  const body = JSON.stringify({ link: typeof link === 'string' ? link : '' });
  const res = await request(port, 'POST', '/activate', body, 900);
  return Boolean(res && res.ok);
}

async function acquireInstanceLock(options = {}) {
  const mark = typeof options.mark === 'string' && options.mark.trim() ? options.mark.trim() : APP_MARK;
  const ports = Array.isArray(options.ports) && options.ports.length ? options.ports : candidatePorts(options);
  const link = typeof options.link === 'string' ? options.link : '';
  const onActivate = options.onActivate;

  for (const port of ports) {
    const probe = await request(port, 'GET', '/ping', null, 350);
    if (isOurApp(probe, mark)) {
      await notifyActivation(port, link);
      return { acquired: false, reason: 'running', port };
    }
    if (probe && probe.ok) continue; // 被其它程序占用，换下一个端口

    const server = createInstanceServer(onActivate, mark);
    const bound = await listenOn(server, port);
    if (bound.ok) return { acquired: true, port, server };
    if (bound.code === 'EADDRINUSE') {
      // 两个实例几乎同时启动：对方可能刚好抢先绑定，短暂等待它开始应答。
      const found = await probeWithRetry(port, 10, 120, mark);
      if (found) {
        await notifyActivation(port, link);
        return { acquired: false, reason: 'running', port };
      }
    }
  }

  // 所有候选端口都不可用且未发现同类实例：退回 Electron 自带单实例锁，不阻断启动。
  return { acquired: true, port: 0, server: null };
}

function closeInstanceServer(server) {
  if (!server) return Promise.resolve();
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    try {
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      server.close(finish);
      setTimeout(finish, 400);
    } catch {
      finish();
    }
  });
}

module.exports = {
  APP_MARK,
  candidatePorts,
  createInstanceServer,
  acquireInstanceLock,
  closeInstanceServer,
};
