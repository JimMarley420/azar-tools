const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { WebSocket } = require('ws');
const { createServer } = require('../v2/server.cjs');

async function fixture(t, options = {}) {
  const app = createServer(options);
  await app.listen(0);
  t.after(() => app.close());
  const url = 'ws://127.0.0.1:' + app.address().port + '/v2';
  const clients = [];
  t.after(() => clients.forEach(ws => ws.terminate()));
  return async (origin) => {
    const ws = new WebSocket(url, origin ? { origin } : {});
    clients.push(ws);
    const inbox = [];
    let wake;
    ws.on('message', raw => {
      inbox.push(JSON.parse(raw.toString()));
      wake?.();
    });
    ws.on('error', () => {});
    await once(ws, 'open', { signal: AbortSignal.timeout(3000) });
    let seq = 0;
    async function next(predicate) {
      const signal = AbortSignal.timeout(3000);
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
    }
    return {
      ws, inbox, next,
      async request(type, payload = {}) {
        const id = String(++seq);
        ws.send(JSON.stringify({ ...payload, type, id }));
        return next(m => m.id === id);
      },
    };
  };
}

async function pair(connect) {
  const host = await connect();
  const created = await host.request('create');
  assert.equal(created.type, 'result');
  const invited = await host.request('invite');
  const guest = await connect();
  const joined = await guest.request('join', { token: invited.token });
  assert.equal(joined.type, 'result');
  return { host, guest, created, invited, joined };
}

test('sessions have distinct owners and invitations are single-use', async t => {
  const connect = await fixture(t);
  const a = await pair(connect);
  const b = await pair(connect);
  assert.notEqual(a.created.session.id, b.created.session.id);
  assert.notEqual(a.created.memberId, b.created.memberId);
  assert.equal(a.joined.session.id, a.created.session.id);
  const replay = await connect();
  assert.equal((await replay.request('join', { token: a.invited.token })).code, 'invalid_invite');
  assert.equal((await a.guest.request('invite')).code, 'forbidden');
  assert.equal((await a.guest.request('create')).code, 'already_joined');
});

test('only the host can grant capabilities, pause and revoke; commands are isolated', async t => {
  const connect = await fixture(t);
  const a = await pair(connect);
  const b = await pair(connect);
  const memberId = a.joined.memberId;
  assert.equal((await a.guest.request('command', { action: 'next' })).code, 'forbidden');
  assert.equal((await a.guest.request('permissions', { memberId, capabilities: ['next'] })).code, 'forbidden');
  assert.equal((await b.host.request('permissions', { memberId, capabilities: ['next'] })).code, 'unknown_member');
  assert.equal((await a.host.request('permissions', { memberId, capabilities: ['next', 'bogus'] })).code, 'invalid_capabilities');
  assert.equal((await a.host.request('permissions', { memberId, capabilities: ['next'] })).type, 'result');
  assert.equal((await a.guest.request('command', { action: 'start' })).code, 'forbidden');
  assert.equal((await a.guest.request('command', { action: 'next', sessionId: b.created.session.id })).type, 'result');
  const command = await a.host.next(m => m.type === 'command');
  assert.equal(command.action, 'next');
  assert.equal(command.memberId, memberId);
  await b.host.request('snapshot');
  assert.equal(b.host.inbox.some(m => m.type === 'command'), false);
  assert.equal((await a.host.request('pause', { paused: true })).type, 'result');
  assert.equal((await a.guest.request('command', { action: 'next' })).code, 'paused');
  assert.equal((await a.guest.request('pause', { paused: false })).code, 'forbidden');
  await a.host.request('pause', { paused: false });
  await a.host.request('permissions', { memberId, capabilities: [] });
  assert.equal((await a.guest.request('command', { action: 'next' })).code, 'forbidden');
  await a.host.request('revoke', { memberId });
  assert.equal((await a.guest.next(m => m.type === 'revoked')).type, 'revoked');
  assert.equal((await a.guest.request('command', { action: 'next' })).code, 'not_joined');
});

test('host disconnect ends the session and invalidates outstanding invitations', async t => {
  const connect = await fixture(t);
  const { host, guest } = await pair(connect);
  const invite = await host.request('invite');
  host.ws.close();
  await guest.next(m => m.type === 'session_closed');
  assert.equal((await guest.request('snapshot')).code, 'not_joined');
  const outsider = await connect();
  assert.equal((await outsider.request('join', { token: invite.token })).code, 'invalid_invite');
});

test('invalid payloads and unknown operations do not crash or authorize clients', async t => {
  const connect = await fixture(t);
  const client = await connect();
  for (const raw of ['null', '[]', '{', '{"id":"bad","type":42}']) {
    client.ws.send(raw);
    assert.equal((await client.next(m => m.type === 'error')).code, 'invalid_message');
  }
  assert.equal((await client.request('notifyGeo')).code, 'unknown_operation');
  assert.equal((await client.request('command', { action: 'next' })).code, 'not_joined');
  assert.equal((await client.request('create')).type, 'result');
});

test('invite expiration and session capacity are enforced', async t => {
  let now = 1000;
  const connect = await fixture(t, { now: () => now, maxSessions: 1, inviteTtlMs: 50 });
  const host = await connect();
  await host.request('create');
  const invite = await host.request('invite');
  const guest = await connect();
  assert.equal((await guest.request('create')).code, 'capacity');
  now += 51;
  assert.equal((await guest.request('join', { token: invite.token })).code, 'invalid_invite');
  await host.request('leave');
  assert.equal((await guest.request('create')).type, 'result');
});

test('browser origins are denied unless explicitly allowed', async t => {
  const connect = await fixture(t, { allowedOrigins: ['https://allowed.example'] });
  await assert.rejects(connect('https://untrusted.example'));
  const allowed = await connect('https://allowed.example');
  assert.equal((await allowed.request('create')).type, 'result');
});

test('guest and outstanding invitation limits apply independently to each session', async t => {
  const connect = await fixture(t, { maxGuests: 1, maxInvites: 1 });
  const host = await connect();
  await host.request('create');
  const first = await host.request('invite');
  assert.equal((await host.request('invite')).code, 'capacity');
  const guest = await connect();
  assert.equal((await guest.request('join', { token: first.token })).type, 'result');
  const second = await host.request('invite');
  const outsider = await connect();
  assert.equal((await outsider.request('join', { token: second.token })).code, 'capacity');
  await guest.request('leave');
  assert.equal((await outsider.request('join', { token: second.token })).type, 'result');
});

test('expired sessions cannot relay a previously authorized command', async t => {
  let now = 1000;
  const connect = await fixture(t, { now: () => now, sessionTtlMs: 100 });
  const { host, guest, joined } = await pair(connect);
  await host.request('permissions', { memberId: joined.memberId, capabilities: ['next'] });
  now += 101;
  assert.equal((await guest.request('command', { action: 'next' })).code, 'not_joined');
  await guest.next(m => m.type === 'session_closed');
  assert.equal((await host.request('snapshot')).code, 'not_joined');
  assert.equal(host.inbox.some(m => m.type === 'command'), false);
});

test('request floods close the connection and invalidate host membership', async t => {
  const connect = await fixture(t, { now: () => 1000 });
  const { host, guest } = await pair(connect);
  const closed = once(host.ws, 'close', { signal: AbortSignal.timeout(3000) });
  for (let i = 0; i < 45; i++) {
    host.ws.send(JSON.stringify({ type: 'snapshot', id: 'flood' + i }));
  }
  const [code] = await closed;
  assert.equal(code, 1008);
  await guest.next(m => m.type === 'session_closed');
  assert.equal((await guest.request('snapshot')).code, 'not_joined');
});
