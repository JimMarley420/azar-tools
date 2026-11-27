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
