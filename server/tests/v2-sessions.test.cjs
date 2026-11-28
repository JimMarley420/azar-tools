const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { spawn, spawnSync } = require('node:child_process');
const { createInterface } = require('node:readline');
const path = require('node:path');
const { WebSocket } = require('ws');
const { createServer } = require('../v2/server.cjs');

async function fixture(t, options = {}) {
  const app = createServer(options);
  await app.listen(0);
  t.after(() => app.close());
  const url = 'ws://127.0.0.1:' + app.address().port + '/v2';
  const clients = [];
  t.after(() => clients.forEach(ws => ws.terminate()));
  return async (origin, endpoint = '/v2') => {
    const ws = new WebSocket(new URL(endpoint, url), origin ? { origin } : {});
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

test('retired relay routes and shared-password joins are not supported by the session relay', async t => {
  const connect = await fixture(t);
  await assert.rejects(connect(undefined, '/'), /403/);
  const client = await connect();
  const base = new URL(client.ws.url);
  base.protocol = 'http:';
  for (const endpoint of ['/', '/overlay.html', '/geo-overlay.html']) {
    const response = await fetch(new URL(endpoint, base), { signal: AbortSignal.timeout(3000) });
    assert.equal(response.status, 404);
  }
  const rejected = await client.request('join', { room: 'TEST', role: 'live', pass: 'example' });
  assert.equal(rejected.type, 'error');
  assert.equal(rejected.code, 'invalid_invite');
  assert.equal((await client.request('snapshot')).code, 'not_joined');
});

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

test('host disconnect suspends control, and grace expiry invalidates invitations and resume tokens', async t => {
  let now = 1000;
  const connect = await fixture(t, { now: () => now, resumeTtlMs: 100 });
  const { host, guest, created, joined } = await pair(connect);
  await host.request('permissions', { memberId: joined.memberId, capabilities: ['next'] });
  const invite = await host.request('invite');
  host.ws.close();
  await guest.next(m => m.type === 'session' && m.session.members.some(x => x.role === 'host' && !x.connected));
  assert.equal((await guest.request('command', { action: 'next' })).code, 'host_unavailable');
  now += 101;
  assert.equal((await guest.request('snapshot')).code, 'not_joined');
  await guest.next(m => m.type === 'session_closed');
  const outsider = await connect();
  assert.equal((await outsider.request('join', { token: invite.token })).code, 'invalid_invite');
  assert.equal((await outsider.request('resume', { token: created.resumeToken })).code, 'invalid_resume');
});

test('host resume preserves identity, permissions and pause state without replaying commands', async t => {
  const connect = await fixture(t);
  const { host, guest, created, joined } = await pair(connect);
  const outsider = await connect();
  assert.equal((await outsider.request('resume', { token: created.resumeToken })).code, 'invalid_resume');
  await host.request('permissions', { memberId: joined.memberId, capabilities: ['next'] });
  await host.request('pause', { paused: true });
  host.ws.close();
  await guest.next(m => m.type === 'session' && m.session.members.some(x => x.role === 'host' && !x.connected));
  const replacement = await connect();
  const resumed = await replacement.request('resume', { token: created.resumeToken });
  assert.equal(resumed.memberId, created.memberId);
  assert.equal(resumed.session.id, created.session.id);
  assert.equal(resumed.session.paused, true);
  assert.deepEqual(resumed.session.members.find(x => x.id === joined.memberId).capabilities, ['next']);
  assert.equal((await guest.request('command', { action: 'next' })).code, 'paused');
  await replacement.request('pause', { paused: false });
  assert.equal((await guest.request('command', { action: 'next' })).type, 'result');
  assert.equal((await replacement.next(m => m.type === 'command')).action, 'next');
  assert.equal((await outsider.request('resume', { token: created.resumeToken })).code, 'invalid_resume');
  await replacement.request('leave');
  await guest.next(m => m.type === 'session_closed');
  assert.equal((await outsider.request('resume', { token: created.resumeToken })).code, 'invalid_resume');
});

test('revocation invalidates an offline guest credential and frees the member slot', async t => {
  const connect = await fixture(t, { maxGuests: 1 });
  const { host, guest, joined } = await pair(connect);
  guest.ws.close();
  await host.next(m => m.type === 'session' && m.session.members.some(x => x.id === joined.memberId && !x.connected));
  const replacement = await connect();
  const resumed = await replacement.request('resume', { token: joined.resumeToken });
  assert.equal(resumed.memberId, joined.memberId);
  replacement.ws.close();
  await host.next(m => m.type === 'session' && m.session.members.some(x => x.id === joined.memberId && !x.connected));
  assert.equal((await host.request('revoke', { memberId: joined.memberId })).type, 'result');
  const outsider = await connect();
  assert.equal((await outsider.request('resume', { token: joined.resumeToken })).code, 'invalid_resume');
  const invitation = await host.request('invite');
  assert.equal((await outsider.request('join', { token: invitation.token })).type, 'result');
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

test('an unjoined connection cannot create or join after its admission deadline', async t => {
  let now = 1000;
  const connect = await fixture(t, { now: () => now });
  const host = await connect();
  assert.equal((await host.request('create')).type, 'result');
  const invite = await host.request('invite');
  const lateJoin = await connect();
  const lateCreate = await connect();
  now += 15000;
  for (const [client, payload] of [
    [lateJoin, { id: 'late-join', type: 'join', token: invite.token }],
    [lateCreate, { id: 'late-create', type: 'create' }],
  ]) {
    const closed = once(client.ws, 'close', { signal: AbortSignal.timeout(3000) });
    client.ws.send(JSON.stringify(payload));
    await closed;
    assert.equal(client.inbox.some(m => m.id === payload.id && m.type === 'result'), false);
  }
  const fresh = await connect();
  const joined = await fresh.request('join', { token: invite.token });
  assert.equal(joined.type, 'result');
  assert.equal((await host.request('snapshot')).session.members.length, 2);
});

test('admission deadline is renewed on leave and enforced for late requests', async t => {
  let now = 1000;
  const connect = await fixture(t, { now: () => now });
  const member = await connect();
  assert.equal((await member.request('create')).type, 'result');
  now += 16000;
  assert.equal((await member.request('snapshot')).type, 'result');
  assert.equal((await member.request('leave')).type, 'result');
  now += 14999;
  assert.equal((await member.request('create')).type, 'result');
  assert.equal((await member.request('leave')).type, 'result');
  now += 15000;
  const closed = once(member.ws, 'close', { signal: AbortSignal.timeout(3000) });
  member.ws.send(JSON.stringify({ id: 'late-create', type: 'create' }));
  await closed;
  assert.equal(member.inbox.some(m => m.id === 'late-create' && m.type === 'result'), false);
});

test('idle unjoined connections release capacity without waiting for the sweep', async t => {
  const connect = await fixture(t, { maxConnections: 2, joinTtlMs: 300 });
  const host = await connect();
  assert.equal((await host.request('create')).type, 'result');
  const idle = await connect();
  const closed = once(idle.ws, 'close', { signal: AbortSignal.timeout(3000) });
  await assert.rejects(connect(), /403/);
  await closed;
  const fresh = await connect();
  const invite = await host.request('invite');
  assert.equal((await fresh.request('join', { token: invite.token })).type, 'result');
  assert.equal((await host.request('snapshot')).session.members.length, 2);
});

test('session creation budget is shared across sockets and does not block existing sessions', async t => {
  let now = 1000;
  const connect = await fixture(t, { now: () => now });
  const host = await connect();
  const created = await host.request('create');
  assert.equal(created.type, 'result');
  const invite = await host.request('invite');

  // Leaving and opening a new socket must not reset the relay-wide budget.
  for (let i = 0; i < 7; i++) {
    const client = await connect();
    assert.equal((await client.request('create')).type, 'result');
    assert.equal((await client.request('leave')).type, 'result');
    const closed = once(client.ws, 'close', { signal: AbortSignal.timeout(3000) });
    client.ws.close();
    await closed;
  }

  const blocked = await connect();
  assert.equal((await blocked.request('create')).code, 'capacity');
  const guest = await connect();
  const joined = await guest.request('join', { token: invite.token });
  assert.equal(joined.type, 'result');
  assert.equal(joined.session.id, created.session.id);
  guest.ws.close();
  await host.next(m => m.type === 'session' &&
    m.session.members.some(member => member.id === joined.memberId && !member.connected));
  const resumed = await connect();
  assert.equal((await resumed.request('resume', { token: joined.resumeToken })).type, 'result');
  assert.equal((await host.request('snapshot')).session.members.length, 2);

  now += 1999;
  assert.equal((await blocked.request('create')).code, 'capacity');
  now += 1;
  assert.equal((await blocked.request('create')).type, 'result');
  const second = await connect();
  assert.equal((await second.request('create')).code, 'capacity');
});

test('session creation budget remains bounded after an idle period', async t => {
  let now = 1000;
  const connect = await fixture(t, { now: () => now });
  now += 120000;
  const client = await connect();
  for (let i = 0; i < 8; i++) {
    assert.equal((await client.request('create')).type, 'result');
    assert.equal((await client.request('leave')).type, 'result');
  }
  assert.equal((await client.request('create')).code, 'capacity');
  // A backward clock adjustment must not replenish the budget.
  now -= 1000;
  assert.equal((await client.request('create')).code, 'capacity');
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

test('control frames preserve normal ping payloads and share a bounded rate across ping and pong', async t => {
  let now = 1000;
  const connect = await fixture(t, { now: () => now });
  const { host, guest, created } = await pair(connect);
  async function ping(payload) {
    const response = once(host.ws, 'pong', { signal: AbortSignal.timeout(3000) });
    host.ws.ping(payload);
    assert.equal((await response)[0].toString(), payload);
  }
  for (let i = 0; i < 10; i++) await ping('normal-' + i);
  assert.equal((await host.request('snapshot')).type, 'result');
  now += 1000;
  for (let i = 0; i < 5; i++) await ping('refill-' + i);
  for (let i = 0; i < 5; i++) host.ws.pong('unsolicited');
  // A subsequent application response acts as an ordering barrier.
  assert.equal((await host.request('snapshot')).type, 'result');
  const closed = once(host.ws, 'close', { signal: AbortSignal.timeout(3000) });
  let excessReplies = 0;
  host.ws.on('pong', () => { excessReplies++; });
  host.ws.ping('over-budget');
  assert.equal((await closed)[0], 1008);
  assert.equal(excessReplies, 0);
  await guest.next(m => m.type === 'session_closed');
  assert.equal((await guest.request('snapshot')).code, 'not_joined');
  const replacement = await connect();
  assert.equal((await replacement.request('resume', { token: created.resumeToken })).code, 'invalid_resume');
});

test('unsolicited pong floods also close an unjoined socket', async t => {
  const connect = await fixture(t, { now: () => 1000 });
  const client = await connect();
  const closed = once(client.ws, 'close', { signal: AbortSignal.timeout(3000) });
  for (let i = 0; i < 11; i++) client.ws.pong('unsolicited');
  assert.equal((await closed)[0], 1008);
  const other = await connect();
  assert.equal((await other.request('create')).type, 'result');
});

test('expired offline guest cannot resume and does not occupy a slot', async t => {
  let now = 1000;
  const connect = await fixture(t, { now: () => now, resumeTtlMs: 100, maxGuests: 1 });
  const { host, guest, joined } = await pair(connect);
  guest.ws.close();
  await host.next(m => m.type === 'session' && m.session.members.some(x => x.id === joined.memberId && !x.connected));
  now += 101;
  const replacement = await connect();
  assert.equal((await replacement.request('resume', { token: joined.resumeToken })).code, 'invalid_resume');
  const invitation = await host.request('invite');
  assert.equal((await replacement.request('join', { token: invitation.token })).type, 'result');
});

test('an offline host cannot receive commands or admit new guests; invitations survive a brief outage', async t => {
  const connect = await fixture(t);
  const { host, guest, created, joined } = await pair(connect);
  await host.request('permissions', { memberId: joined.memberId, capabilities: ['next'] });
  const invitation = await host.request('invite');
  host.ws.close();
  await guest.next(m => m.type === 'session' && m.session.members.some(x => x.role === 'host' && !x.connected));
  assert.equal((await guest.request('command', { action: 'next' })).code, 'host_unavailable');
  const newcomer = await connect();
  assert.equal((await newcomer.request('join', { token: invitation.token })).code, 'host_unavailable');
  const replacement = await connect();
  assert.equal((await replacement.request('resume', { token: created.resumeToken })).type, 'result');
  assert.equal((await newcomer.request('join', { token: invitation.token })).type, 'result');
  await replacement.request('snapshot');
  assert.equal(replacement.inbox.some(m => m.type === 'command'), false);
});

test('private messages require explicit permission, remain isolated and are rate limited across resume', async t => {
  let clock = 1000;
  const connect = await fixture(t, { now: () => clock });
  const a = await pair(connect);
  const b = await pair(connect);
  const memberId = a.joined.memberId;
  const text = '<b>private</b>';
  const send = (guest, value) => guest.request('command', { action: 'message', text: value });
  assert.equal((await send(a.guest, text)).code, 'forbidden');
  assert.equal((await a.guest.request('permissions', { memberId, capabilities: ['message'] })).code, 'forbidden');
  assert.equal((await a.host.request('permissions', { memberId, capabilities: ['message'] })).type, 'result');
  assert.equal((await a.host.request('command', { action: 'message', text })).code, 'forbidden');
  for (const value of ['', '   ', 'a'.repeat(241), 'a\nb', 123, null]) {
    assert.equal((await send(a.guest, value)).code, 'invalid_text');
  }
  assert.equal((await send(a.guest, text)).type, 'result');
  assert.deepEqual(await a.host.next(m => m.type === 'command'), { type: 'command', action: 'message', memberId, text });
  await b.host.request('snapshot');
  assert.equal(b.host.inbox.some(m => m.type === 'command'), false);
  assert.equal((await send(a.guest, 'again')).code, 'message_rate');
  a.guest.ws.close();
  await a.host.next(m => m.type === 'session' && m.session.members.some(x => x.id === memberId && !x.connected));
  const resumed = await connect();
  assert.equal((await resumed.request('resume', { token: a.joined.resumeToken })).type, 'result');
  assert.equal((await send(resumed, 'again')).code, 'message_rate');
  clock += 2000;
  await a.host.request('pause', { paused: true });
  assert.equal((await send(resumed, text)).code, 'paused');
  await a.host.request('pause', { paused: false });
  assert.equal((await send(resumed, 'new')).type, 'result');
  assert.equal((await a.host.next(m => m.type === 'command')).text, 'new');
  await a.host.request('permissions', { memberId, capabilities: [] });
  assert.equal((await send(resumed, text)).code, 'forbidden');
  await a.host.request('revoke', { memberId });
  assert.equal((await send(resumed, text)).code, 'not_joined');
});

test('Spotify requests require readiness and individual grants, are isolated and single-use', async t => {
  let time = 100000;
  const connect = await fixture(t, { now: () => time });
  const a = await pair(connect), b = await pair(connect);
  const memberId = a.joined.memberId;
  const request = (guest, operation = 'next') => guest.request('command', { action: 'spotify_request', operation });
  const decide = (host, event, accept = true) => host.request('spotify_decide', { memberId: event.memberId, requestId: event.requestId, accept });
  assert.equal((await request(a.guest)).code, 'forbidden');
  assert.equal((await a.guest.request('spotify_ready', { ready: true })).code, 'forbidden');
  assert.equal((await a.host.request('permissions', { memberId, capabilities: ['spotify_request'] })).type, 'result');
  assert.equal((await request(a.guest)).code, 'spotify_unavailable');
  await a.host.request('spotify_ready', { ready: true });
  assert.equal((await request(a.guest, 'arbitrary-url')).code, 'spotify_action');
  assert.equal((await request(a.guest)).type, 'result');
  const first = await a.host.next(m => m.action === 'spotify_request');
  assert.deepEqual(Object.keys(first).sort(), ['action', 'memberId', 'operation', 'requestId', 'type']);
  assert.equal(first.operation, 'next');
  assert.equal(first.memberId, memberId);
  await b.host.request('snapshot');
  assert.equal(b.host.inbox.some(m => m.action === 'spotify_request'), false);
  assert.equal((await decide(b.host, first)).code, 'spotify_request_gone');
  assert.equal((await decide(a.guest, first)).code, 'forbidden');
  assert.equal((await request(a.guest)).code, 'spotify_request_rate');
  time += 5000;
  assert.equal((await request(a.guest)).code, 'spotify_pending');
  assert.equal((await decide(a.host, first, false)).type, 'result');
  assert.equal((await decide(a.host, first)).code, 'spotify_request_gone');
  assert.equal((await request(a.guest, 'play')).type, 'result');
  const second = await a.host.next(m => m.action === 'spotify_request');
  assert.equal((await decide(a.host, second)).operation, 'play');
  assert.equal((await decide(a.host, second)).code, 'spotify_request_gone');
});

test('Spotify pending requests are cleared on permission loss, expiry, pause and reconnect', async t => {
  let time = 100000;
  const connect = await fixture(t, { now: () => time });
  const a = await pair(connect);
  const memberId = a.joined.memberId;
  const grant = capabilities => a.host.request('permissions', { memberId, capabilities });
  const ready = () => a.host.request('spotify_ready', { ready: true });
  const ask = async guest => {
    time += 5000;
    assert.equal((await guest.request('command', { action: 'spotify_request', operation: 'pause' })).type, 'result');
    return a.host.next(m => m.action === 'spotify_request');
  };
  const decide = (host, event) => host.request('spotify_decide', { memberId, requestId: event.requestId, accept: true });
  await grant(['spotify_request']); await ready();
  let event = await ask(a.guest);
  await grant([]); await grant(['spotify_request']);
  assert.equal((await decide(a.host, event)).code, 'spotify_request_gone');
  event = await ask(a.guest);
  time += 30000;
  assert.equal((await decide(a.host, event)).code, 'spotify_request_gone');
  event = await ask(a.guest);
  await a.host.request('pause', { paused: true });
  await a.host.request('pause', { paused: false });
  await ready();
  assert.equal((await decide(a.host, event)).code, 'spotify_request_gone');
  event = await ask(a.guest);
  await a.host.request('spotify_ready', { ready: false });
  await ready();
  assert.equal((await decide(a.host, event)).code, 'spotify_request_gone');
  event = await ask(a.guest);
  a.guest.ws.close();
  await a.host.next(m => m.type === 'session' && m.session.members.some(x => x.id === memberId && !x.connected));
  const replacement = await connect();
  assert.equal((await replacement.request('resume', { token: a.joined.resumeToken })).type, 'result');
  assert.equal((await decide(a.host, event)).code, 'spotify_request_gone');
  assert.equal((await replacement.request('command', { action: 'spotify_request', operation: 'next' })).code, 'spotify_request_rate');
  event = await ask(replacement);
  a.host.ws.close();
  await replacement.next(m => m.type === 'session' && !m.session.members.find(x => x.role === 'host').connected);
  const host = await connect();
  const resumed = await host.request('resume', { token: a.created.resumeToken });
  assert.equal(resumed.session.spotifyReady, false);
  await host.request('spotify_ready', { ready: true });
  assert.equal((await decide(host, event)).code, 'spotify_request_gone');
  assert.equal(host.inbox.some(m => m.action === 'spotify_request'), false);
  time += 5000;
  assert.equal((await replacement.request('command', { action: 'spotify_request', operation: 'previous' })).type, 'result');
  const last = await host.next(m => m.action === 'spotify_request');
  await host.request('revoke', { memberId });
  assert.equal((await decide(host, last)).code, 'spotify_request_gone');
});

test('track requests carry bounded text only to the host and share the Spotify authorization and rate limit', async t => {
  let time = 100000;
  const connect = await fixture(t, { now: () => time });
  const a = await pair(connect), b = await pair(connect);
  const memberId = a.joined.memberId;
  const ask = query => a.guest.request('command', { action: 'spotify_request', operation: 'track', query });
  assert.equal((await ask('song')).code, 'forbidden');
  await a.host.request('permissions', { memberId, capabilities: ['spotify_request'] });
  assert.equal((await ask('song')).code, 'spotify_unavailable');
  await a.host.request('spotify_ready', { ready: true });
  for (const query of ['', '   ', 'a'.repeat(121), 'a\nb', {}, null])
    assert.equal((await ask(query)).code, 'spotify_query');
  assert.equal((await ask('  Another Love  ')).type, 'result');
  const event = await a.host.next(m => m.action === 'spotify_request');
  assert.deepEqual(event, { type: 'command', action: 'spotify_request', operation: 'track',
    memberId, requestId: event.requestId, query: 'Another Love' });
  await b.host.request('snapshot');
  await a.guest.request('snapshot');
  assert.equal(b.host.inbox.some(m => m.action === 'spotify_request'), false);
  assert.equal(a.guest.inbox.some(m => m.action === 'spotify_request'), false);
  assert.equal((await a.guest.request('command', { action: 'spotify_request', operation: 'next' })).code, 'spotify_request_rate');
  const decide = () => a.host.request('spotify_decide', { memberId, requestId: event.requestId, accept: true });
  time += 30000;
  assert.equal((await decide()).operation, 'track');
  assert.equal((await decide()).code, 'spotify_request_gone');
  await ask('second');
  const second = await a.host.next(m => m.action === 'spotify_request');
  time += 90000;
  assert.equal((await a.host.request('spotify_decide', { memberId, requestId: second.requestId, accept: true })).code, 'spotify_request_gone');
  await ask('third');
  const third = await a.host.next(m => m.action === 'spotify_request');
  await a.host.request('permissions', { memberId, capabilities: [] });
  assert.equal((await a.host.request('spotify_decide', { memberId, requestId: third.requestId, accept: true })).code, 'spotify_request_gone');
});

async function attachOverlay(connect, host, token) {
  const origin = new URL(host.ws.url);
  origin.protocol = 'http:';
  const viewer = await connect(origin.origin, '/v2/overlay');
  viewer.ws.send(JSON.stringify({ type: 'attach', token }));
  return viewer;
}

test('OBS uses a single-use read-only credential, isolated cues and a fixed per-room rate limit', async t => {
  let time = 100000;
  const connect = await fixture(t, { now: () => time });
  const a = await pair(connect), b = await pair(connect);
  assert.equal((await a.guest.request('overlay_create')).code, 'forbidden');
  assert.equal((await a.guest.request('overlay_cue')).code, 'forbidden');
  assert.equal((await a.guest.request('overlay_stop')).code, 'forbidden');
  assert.equal((await a.host.request('overlay_cue')).code, 'overlay_unavailable');
  const keyA = await a.host.request('overlay_create');
  const keyB = await b.host.request('overlay_create');
  assert.match(keyA.token, /^[a-f0-9]{64}$/);
  assert.notEqual(keyA.token, keyB.token);
  assert.equal(keyA.expiresAt, time + 300000);
  const viewerA = await attachOverlay(connect, a.host, keyA.token);
  const viewerB = await attachOverlay(connect, b.host, keyB.token);
  assert.deepEqual(await viewerA.next(m => m.type === 'ready'), { type: 'ready' });
  await viewerB.next(m => m.type === 'ready');
  const snap = await a.guest.request('snapshot');
  assert.equal(snap.session.overlayConnected, true);
  assert.equal(JSON.stringify(snap).includes(keyA.token), false);
  assert.equal(viewerA.inbox.length, 0);
  const replay = await attachOverlay(connect, a.host, keyA.token);
  assert.equal((await once(replay.ws, 'close', { signal: AbortSignal.timeout(3000) }))[0], 1008);
  await assert.rejects(connect('https://untrusted.example', '/v2/overlay'));
  assert.equal((await a.host.request('overlay_cue', { duration: 60000, color: 'white' })).type, 'result');
  assert.deepEqual(await viewerA.next(m => m.type === 'cue'), { type: 'cue' });
  assert.equal((await b.host.request('overlay_stop')).type, 'result');
  assert.deepEqual(await viewerB.next(() => true), { type: 'clear' });
  assert.equal((await a.host.request('overlay_cue')).code, 'overlay_rate');
  const closedA = once(viewerA.ws, 'close', { signal: AbortSignal.timeout(3000) });
  await a.host.request('overlay_stop');
  assert.deepEqual(await viewerA.next(m => m.type === 'clear'), { type: 'clear' });
  await closedA;
  const key2 = await a.host.request('overlay_create');
  const viewer2 = await attachOverlay(connect, a.host, key2.token);
  await viewer2.next(m => m.type === 'ready');
  assert.equal((await a.host.request('overlay_cue')).code, 'overlay_rate');
  time += 10000;
  assert.equal((await a.host.request('overlay_cue')).type, 'result');
  await viewer2.next(m => m.type === 'cue');
  await a.host.next(m => m.type === 'session' && m.session.overlayConnected);
  a.host.inbox.length = 0;
  const closed2 = once(viewer2.ws, 'close', { signal: AbortSignal.timeout(3000) });
  viewer2.ws.send(JSON.stringify({ type: 'create', id: 'illegal' }));
  assert.equal((await closed2)[0], 1008);
  await a.host.next(m => m.type === 'session' && !m.session.overlayEnabled);
  assert.equal((await a.host.request('snapshot')).session.overlayConnected, false);
});

test('OBS pairing expires and is invalidated by pause, host suspension and session expiry', async t => {
  let time = 100000;
  const connect = await fixture(t, { now: () => time, sessionTtlMs: 600000 });
  const a = await pair(connect);
  let key = await a.host.request('overlay_create');
  time += 300001;
  const expired = await attachOverlay(connect, a.host, key.token);
  assert.equal((await once(expired.ws, 'close', { signal: AbortSignal.timeout(3000) }))[0], 1008);
  key = await a.host.request('overlay_create');
  let viewer = await attachOverlay(connect, a.host, key.token);
  await viewer.next(m => m.type === 'ready');
  let closed = once(viewer.ws, 'close', { signal: AbortSignal.timeout(3000) });
  await a.host.request('pause', { paused: true });
  await viewer.next(m => m.type === 'clear');
  await closed;
  assert.equal((await a.host.request('overlay_create')).code, 'paused');
  await a.host.request('pause', { paused: false });
  assert.equal((await a.host.request('overlay_cue')).code, 'overlay_unavailable');
  key = await a.host.request('overlay_create');
  viewer = await attachOverlay(connect, a.host, key.token);
  await viewer.next(m => m.type === 'ready');
  closed = once(viewer.ws, 'close', { signal: AbortSignal.timeout(3000) });
  a.host.ws.close();
  await viewer.next(m => m.type === 'clear');
  await closed;
  await a.guest.next(m => m.type === 'session' && m.session.members.some(x => x.role === 'host' && !x.connected));
  const replacement = await connect();
  const resumed = await replacement.request('resume', { token: a.created.resumeToken });
  assert.equal(resumed.session.overlayEnabled, false);
  key = await replacement.request('overlay_create');
  viewer = await attachOverlay(connect, replacement, key.token);
  await viewer.next(m => m.type === 'ready');
  closed = once(viewer.ws, 'close', { signal: AbortSignal.timeout(3000) });
  time += 300000;
  assert.equal((await replacement.request('overlay_cue')).code, 'not_joined');
  await viewer.next(m => m.type === 'clear');
  await closed;
});

test('OBS source HTTP serves static credential-free content with restrictive headers', async t => {
  const connect = await fixture(t);
  const a = await pair(connect);
  const url = new URL(a.host.ws.url);
  url.protocol = 'http:';
  const response = await fetch(new URL('/v2/overlay', url));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
  assert.match(response.headers.get('content-security-policy'), /default-src 'none'/);
  assert.match(await response.text(), /<div id="cue" aria-hidden="true" hidden>/);
  const script = await fetch(new URL('/v2/overlay.js', url));
  assert.equal(script.status, 200);
  assert.match(script.headers.get('content-type'), /javascript/);
  assert.equal((await fetch(new URL('/v2/overlay?token=secret', url))).status, 404);
});

test('session expiry notifies the still-connected host so local integrations stop', async t => {
  let time = 100000;
  const connect = await fixture(t, { now: () => time, sessionTtlMs: 1000 });
  const a = await pair(connect);
  await a.host.request('spotify_ready', { ready: true });
  const key = await a.host.request('overlay_create');
  const viewer = await attachOverlay(connect, a.host, key.token);
  await viewer.next(m => m.type === 'ready');
  time += 1000;
  assert.equal((await a.guest.request('snapshot')).code, 'not_joined');
  assert.deepEqual(await a.host.next(m => m.type === 'session_closed'), { type: 'session_closed' });
  assert.deepEqual(await a.guest.next(m => m.type === 'session_closed'), { type: 'session_closed' });
  assert.deepEqual(await viewer.next(m => m.type === 'clear'), { type: 'clear' });
  assert.equal((await a.host.request('overlay_cue')).code, 'not_joined');
  assert.equal((await a.host.request('create')).session.spotifyReady, false);
});


test('source download is opt-in, exact and limited to GET and HEAD', async t => {
  const archive = Buffer.from('test archive bytes');
  const origin = 'chrome-extension://' + 'a'.repeat(32);
  for (const invalid of [Buffer.alloc(0), Buffer.alloc(1024 * 1024 + 1), 'path']) {
    assert.throws(() => createServer({ sourceArchive: invalid }), /Invalid relay source archive/);
  }
  const app = createServer({ production: true, allowedOrigins: [origin], sourceArchive: archive });
  await app.listen(0);
  t.after(() => app.close());
  const base = 'http://127.0.0.1:' + app.address().port;
  const response = await fetch(base + '/source');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'application/gzip');
  assert.equal(response.headers.get('content-length'), String(archive.length));
  assert.equal(response.headers.get('content-disposition'), 'attachment; filename="AzarRemote-Relay-Source.tar.gz"');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), archive);
  const head = await fetch(base + '/source', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('content-length'), String(archive.length));
  assert.equal(await head.text(), '');
  for (const [endpoint, method] of [['/source', 'POST'], ['/source?file=server.js', 'GET'], ['/source/server.js', 'GET']]) {
    assert.equal((await fetch(base + endpoint, { method })).status, 404);
  }
});

test('production binds the container network, serves health, rejects unknown origins and disables local overlay', async t => {
  const origin = 'chrome-extension://' + 'a'.repeat(32);
  assert.throws(() => createServer({ production: true }), /explicit Chromium/);
  assert.throws(() => createServer({ production: true, allowedOrigins: ['*'] }), /explicit Chromium/);
  const app = createServer({ production: true, allowedOrigins: [origin] });
  await app.listen(0);
  t.after(() => app.close());
  assert.equal(app.address().address, '0.0.0.0');
  const base = 'http://127.0.0.1:' + app.address().port;
  const health = await fetch(base + '/healthz');
  assert.equal(health.status, 200);
  assert.equal(await health.text(), 'ok');
  const head = await fetch(base + '/healthz', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  assert.equal((await fetch(base + '/healthz', { method: 'POST' })).status, 404);
  assert.equal((await fetch(base + '/unknown', { method: 'HEAD' })).status, 404);
  assert.equal((await fetch(base + '/source')).status, 404);
  assert.equal((await fetch(base + '/source', { method: 'HEAD' })).status, 404);
  assert.equal((await fetch(base + '/v2/overlay')).status, 404);
  assert.equal((await fetch(base + '/v2/overlay.js')).status, 404);
  for (const [endpoint, options] of [
    ['/v2', { origin: 'https://example.com' }],
    ['/v2/overlay', { origin: base }]
  ]) {
    const rejected = new WebSocket(base.replace('http:', 'ws:') + endpoint, options);
    const [error] = await new Promise(resolve => rejected.once('error', err => resolve([err])));
    assert.match(error.message, /403/);
  }
  const ws = new WebSocket(base.replace('http:', 'ws:') + '/v2', { origin });
  ws.on('error', () => {});
  t.after(() => ws.terminate());
  await once(ws, 'open', { signal: AbortSignal.timeout(3000) });
  const created = once(ws, 'message', { signal: AbortSignal.timeout(3000) });
  ws.send(JSON.stringify({ id: 'create', type: 'create' }));
  assert.equal(JSON.parse((await created)[0]).type, 'result');
  const denied = once(ws, 'message', { signal: AbortSignal.timeout(3000) });
  ws.send(JSON.stringify({ id: 'overlay', type: 'overlay_create' }));
  assert.equal(JSON.parse((await denied)[0]).code, 'overlay_unavailable');
});


test('CLI development relay accepts an ephemeral port and reports its actual address', async t => {
  const relay = spawn(process.execPath, [path.join(__dirname, '../v2/server.cjs')], {
    env: { ...process.env, V2_MODE: 'development', V2_PORT: '0', V2_ALLOWED_ORIGINS: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = once(relay, 'close');
  t.after(async () => {
    relay.kill('SIGTERM');
    await exited;
  });
  const output = createInterface({ input: relay.stdout });
  const [line] = await once(output, 'line', { signal: AbortSignal.timeout(5000) });
  const match = /^v2 development relay listening on 127\.0\.0\.1:([1-9][0-9]*)$/.exec(line);
  assert.ok(match, line);
  const health = await fetch('http://127.0.0.1:' + match[1] + '/healthz', { signal: AbortSignal.timeout(3000) });
  assert.equal(health.status, 200);
  assert.equal(await health.text(), 'ok');
});

test('CLI production relay rejects ephemeral and malformed ports', () => {
  for (const port of ['0', '', '-1', '65536', '0xFD3']) {
    const result = spawnSync(process.execPath, [path.join(__dirname, '../v2/server.cjs')], {
      env: { ...process.env, V2_MODE: 'production', V2_PORT: port,
        V2_ALLOWED_ORIGINS: 'chrome-extension://' + 'a'.repeat(32) },
      encoding: 'utf8', timeout: 5000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Invalid relay port/);
  }
});
