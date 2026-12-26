'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const {
  APP_MARK,
  candidatePorts,
  acquireInstanceLock,
  closeInstanceServer,
} = require('../src/instance-lock');

function testPorts(count = 3) {
  const base = 42000 + Math.floor(Math.random() * 4000);
  return Array.from({ length: count }, (_, i) => base + i);
}

function httpGet(port, route) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: route, timeout: 1000 }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', () => resolve({ status: 0, body: '' }));
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, body: '' }); });
  });
}

test('candidatePorts：生成 12 个不重复且位于安全静态端口段的端口', () => {
  const ports = candidatePorts();
  assert.equal(ports.length, 12);
  assert.equal(new Set(ports).size, 12);
  for (const port of ports) {
    assert.ok(port >= 40000 && port <= 49151, `port ${port} should be in 40000-49151`);
  }
});

test('acquireInstanceLock：首个实例拿到锁并响应 ping，第二个实例被拒绝并通知首个实例', async () => {
  const ports = testPorts();
  const activated = [];
  const first = await acquireInstanceLock({ ports, onActivate: (p) => activated.push(p) });
  try {
    assert.equal(first.acquired, true);
    assert.ok(first.server, 'first instance should own a server');
    const ping = await httpGet(first.port, '/ping');
    assert.equal(ping.status, 200);
    assert.equal(JSON.parse(ping.body).app, APP_MARK);

    const second = await acquireInstanceLock({ ports, link: 'https://www.bilibili.com/video/BV1test' });
    assert.equal(second.acquired, false);
    assert.equal(second.reason, 'running');
    assert.equal(second.port, first.port);

    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.deepEqual(activated, [{ link: 'https://www.bilibili.com/video/BV1test' }]);
  } finally {
    await closeInstanceServer(first.server);
  }
});

test('acquireInstanceLock：前一个实例退出后可以重新启动', async () => {
  const ports = testPorts();
  const first = await acquireInstanceLock({ ports });
  assert.equal(first.acquired, true);
  await closeInstanceServer(first.server);

  const again = await acquireInstanceLock({ ports });
  try {
    assert.equal(again.acquired, true);
    assert.ok(again.server);
    assert.equal(again.port, ports[0]);
  } finally {
    await closeInstanceServer(again.server);
  }
});

test('acquireInstanceLock：端口被其它程序占用时自动跳过，不影响启动', async () => {
  const ports = testPorts(2);
  const foreign = http.createServer((_req, res) => {
    res.writeHead(404);
    res.end('not tielian');
  });
  await new Promise((resolve) => foreign.listen({ host: '127.0.0.1', port: ports[0], exclusive: true }, resolve));
  try {
    const lock = await acquireInstanceLock({ ports });
    try {
      assert.equal(lock.acquired, true);
      assert.ok(lock.server);
      assert.equal(lock.port, ports[1]);
    } finally {
      await closeInstanceServer(lock.server);
    }
  } finally {
    await new Promise((resolve) => foreign.close(resolve));
  }
});

test('acquireInstanceLock：全部候选端口被外部占用时降级放行而不是卡死', async () => {
  const ports = testPorts(2);
  const servers = [];
  for (const port of ports) {
    const s = http.createServer((_req, res) => { res.writeHead(404); res.end('other'); });
    await new Promise((resolve) => s.listen({ host: '127.0.0.1', port, exclusive: true }, resolve));
    servers.push(s);
  }
  try {
    const lock = await acquireInstanceLock({ ports });
    assert.equal(lock.acquired, true);
    assert.equal(lock.server, null);
  } finally {
    for (const s of servers) await new Promise((resolve) => s.close(resolve));
  }
});

test('acquireInstanceLock：两个实例同时启动时只有一个成功', async () => {
  const ports = testPorts(2);
  const results = await Promise.all([
    acquireInstanceLock({ ports }),
    acquireInstanceLock({ ports }),
  ]);
  const winners = results.filter((r) => r.acquired);
  const losers = results.filter((r) => !r.acquired);
  try {
    assert.equal(winners.length, 1);
    assert.equal(losers.length, 1);
    assert.equal(winners[0].port, losers[0].port);
  } finally {
    for (const r of winners) await closeInstanceServer(r.server);
  }
});
