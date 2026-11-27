const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function setup(initialReduced = false) {
  const cue = { hidden: true };
  const token = 'a'.repeat(64);
  const handlers = new Map(), timers = new Map();
  let clock = 0, id = 0, socket, mediaChange, pagehide;
  const reduced = { matches: initialReduced, addEventListener(type, fn) { mediaChange = fn; } };
  class Socket {
    constructor(url) { assert.equal(url, 'ws://127.0.0.1:4051/v2/overlay'); socket = this; }
    addEventListener(type, fn) { handlers.set(type, fn); }
    send(raw) { this.sent = JSON.parse(raw); }
    close() { handlers.get('close')?.(); }
  }
  vm.runInNewContext(readFileSync(path.join(__dirname, '../v2/overlay.js'), 'utf8'), {
    document: { getElementById: () => cue },
    location: { hash: '#' + token, host: '127.0.0.1:4051', pathname: '/v2/overlay' },
    history: { replaceState(_state, _title, pathname) { assert.equal(pathname, '/v2/overlay'); } },
    WebSocket: Socket, matchMedia: () => reduced, performance: { now: () => clock },
    setTimeout(fn, ms) { assert.equal(ms, 2000); timers.set(++id, fn); return id; },
    clearTimeout(timer) { timers.delete(timer); },
    window: { addEventListener(type, fn) { pagehide = fn; } },
  });
  return {
    cue, socket, timers, token,
    emit: type => handlers.get(type)?.(),
    message: type => handlers.get('message')({ data: JSON.stringify({ type }) }),
    advance: ms => { clock += ms; },
    finish: () => { for (const fn of [...timers.values()]) fn(); },
    reduce: value => { reduced.matches = value; mediaChange(); },
    pagehide: () => pagehide(),
  };
}

test('OBS renderer never displays a cue before readiness, limits duration and clears on close', () => {
  const f = setup();
  f.emit('open');
  assert.deepEqual(f.socket.sent, { type: 'attach', token: f.token });
  f.message('cue');
  assert.equal(f.cue.hidden, true);
  f.message('ready');
  f.message('cue');
  assert.equal(f.cue.hidden, false);
  f.finish();
  assert.equal(f.cue.hidden, true);
  f.message('cue');
  assert.equal(f.cue.hidden, true);
  f.advance(10000);
  f.message('cue');
  assert.equal(f.cue.hidden, false);
  f.message('clear');
  assert.equal(f.cue.hidden, true);
  f.advance(10000);
  f.message('cue');
  assert.equal(f.cue.hidden, true);
  f.message('ready');
  f.message('cue');
  assert.equal(f.cue.hidden, false);
  f.emit('close');
  assert.equal(f.cue.hidden, true);
  assert.equal(f.timers.size, 0);
});
test('OBS reduced-motion preference suppresses cues and clears an existing marker', () => {
  const f = setup(true);
  f.message('ready');
  f.message('cue');
  assert.equal(f.cue.hidden, true);
  f.reduce(false);
  f.message('cue');
  assert.equal(f.cue.hidden, false);
  f.reduce(true);
  assert.equal(f.cue.hidden, true);
  f.advance(10000);
  f.message('cue');
  assert.equal(f.cue.hidden, true);
  f.pagehide();
  assert.equal(f.timers.size, 0);
});
