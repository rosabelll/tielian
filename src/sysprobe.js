'use strict';

const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');

/**
 * Spawns bin/sysprobe.exe and turns its JSON lines into 'change' events.
 * Falls back silently (state stays null) if the helper cannot run.
 */
class SysProbe extends EventEmitter {
  constructor(options = {}) {
    super();
    this.probePath = options.probePath || '';
    // Extra CLI arguments (e.g. --bar-hwnd=... to enable the in-probe z-order guard).
    this.args = Array.isArray(options.args) ? options.args.map((item) => String(item)) : [];
    this.log = typeof options.log === 'function' ? options.log : () => {};
    this.state = null;
    this.child = null;
    this.buffer = '';
    this.stopped = false;
    this.retryTimer = null;
    this.lastKey = '';
  }

  start() {
    this.stopped = false;
    if (!this.probePath || !fs.existsSync(this.probePath)) {
      this.log(`sysprobe not found: ${this.probePath}`);
      this.emit('unavailable');
      return;
    }
    this._spawn();
  }

  _spawn() {
    if (this.stopped || this.child) return;
    let child;
    try {
      child = spawn(this.probePath, this.args, {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      this.log(`sysprobe spawn failed: ${error.message}`);
      this.emit('unavailable');
      this._scheduleRetry();
      return;
    }
    this.child = child;
    this.buffer = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => this._onData(chunk));
    child.stderr.on('data', () => { /* ignored */ });
    child.on('error', (error) => {
      this.log(`sysprobe error: ${error.message}`);
    });
    child.on('close', () => {
      if (this.child === child) this.child = null;
      if (!this.stopped) {
        this.emit('unavailable');
        this._scheduleRetry();
      }
    });
  }

  _scheduleRetry() {
    if (this.stopped || this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this._spawn();
    }, 4000);
  }

  _onData(chunk) {
    this.buffer += chunk;
    let newline = this.buffer.indexOf('\n');
    while (newline !== -1) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (line) this._onLine(line);
      newline = this.buffer.indexOf('\n');
    }
    if (this.buffer.length > 65536) this.buffer = '';
  }

  _onLine(line) {
    let payload;
    try {
      payload = JSON.parse(line);
    } catch {
      return;
    }
    if (!payload || payload.error) return;
    const previous = this.state;
    this.state = payload;
    this.emit('sample', payload);
    const key = JSON.stringify(payload);
    if (key !== this.lastKey) {
      this.lastKey = key;
      this.emit('change', payload, previous);
    }
  }

  getState() {
    return this.state;
  }

  stop() {
    this.stopped = true;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    const child = this.child;
    this.child = null;
    if (!child) return;
    try {
      if (process.platform === 'win32' && child.pid) {
        const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore',
        });
        killer.on('error', () => {
          try { child.kill(); } catch { /* ignore */ }
        });
      } else {
        child.kill();
      }
    } catch {
      try { child.kill(); } catch { /* ignore */ }
    }
  }
}

module.exports = { SysProbe };
