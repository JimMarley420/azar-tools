const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const WebSocket = require('ws');

function withTimeout(promise, label, ms = 4000) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Timeout: ' + label)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

async function startServer(t) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'azar-foundation-'));
  const pass = randomBytes(24).toString('hex');
  const child = spawn(process.execPath, [path.resolve(__dirname, '../server.js')], {
    cwd,
    env: {
      ...process.env,
      PORT: '0',
      AZAR_PASS: pass,
      DISCORD_WEBHOOK_ENABLED: 'false',
      DISCORD_WEBHOOK_URL: '',
      SPOTIFY_CLIENT_ID: '',
      SPOTIFY_CLIENT_SECRET: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  const closed = once(child, 'close');
  // Attach a handler immediately so spawn errors cannot become unhandled rejections.
  closed.catch(() => {});
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    try { await withTimeout(closed, 'server exit'); }
    finally { rmSync(cwd, { recursive: true, force: true }); }
  });
  const port = await withTimeout(new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', code => reject(new Error('Server exited: ' + code + '\n' + stderr)));
    child.stdout.on('data', chunk => {
      output += chunk;
      const match = output.match(/server listening on ws:\/\/localhost:(\d+)/);
      if (match) resolve(Number(match[1]));
    });
  }), 'server readiness');
  assert.ok(port > 0);
  return { url: 'ws://127.0.0.1:' + port, pass };
}

async function connect(t, url) {
  const ws = new WebSocket(url);
  t.after(() => ws.terminate());
  const inbox = [];
  let wake;
  ws.on('message', data => {
    inbox.push(JSON.parse(data.toString()));
    if (wake) wake();
  });
  // Keep later transport errors from becoming unhandled exceptions.
  ws.on('error', () => {});
  await once(ws, 'open', { signal: AbortSignal.timeout(4000) });
  return {
    send(message) { ws.send(JSON.stringify(message)); },
    async next(predicate) {
      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(4000)]);
      try {
        while (true) {
          const index = inbox.findIndex(predicate);
          if (index !== -1) return inbox.splice(index, 1)[0];
          await new Promise((resolve, reject) => {
            if (signal.aborted) return reject(signal.reason);
            const abort = () => { wake = undefined; reject(signal.reason); };
            wake = () => {
              wake = undefined;
              signal.removeEventListener('abort', abort);
              resolve();
            };
            signal.addEventListener('abort', abort, { once: true });
          });
        }
      } finally {
        controller.abort();
      }
    },
  };
}

async function join(t, server, room, role) {
  const client = await connect(t, server.url);
  client.send({ type: 'join', room, role, pass: server.pass });
  const joined = await client.next(message => message.type === 'joined');
  assert.equal(joined.room, room);
  assert.equal(joined.role, role);
  return client;
}

test('legacy joins reject a wrong password and accept the configured password', async t => {
  const server = await startServer(t);
  const rejected = await connect(t, server.url);
  rejected.send({ type: 'join', room: 'TESTA', role: 'live', pass: 'invalid' });
  assert.equal((await rejected.next(m => m.type === 'error')).code, 'bad_pass');
  await join(t, server, 'TESTA', 'live');
});

test('module settings stay local to the room', async t => {
  const server = await startServer(t);
  const host = await join(t, server, 'TESTA', 'live');
  await host.next(m => m.type === 'modules');
  const observer = await join(t, server, 'TESTA', 'overlay');
  assert.equal((await observer.next(m => m.type === 'modules')).modules.spotify, true);
  host.send({ type: 'modules', modules: { spotify: false } });
  assert.equal((await observer.next(m => m.type === 'modules')).modules.spotify, false);
  const other = await join(t, server, 'TESTB', 'overlay');
  assert.equal((await other.next(m => m.type === 'modules')).modules.spotify, true);
});
