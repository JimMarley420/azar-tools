const { test } = require('node:test');
const assert = require('node:assert/strict');
const { WebSocket } = require('ws');
const { createServer } = require('../v2/server.cjs');
const { SessionClient } = require('../../extension/session-client.js');

async function until(predicate, ms = 5000) {
  const deadline = Date.now() + ms;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error('State not reached');
    await new Promise(resolve => setTimeout(resolve, 15));
  }
}

async function fixture(t) {
  const app = createServer();
  await app.listen(0);
  const url = 'ws://127.0.0.1:' + app.address().port + '/v2';
  const clients = [];
  t.after(async () => {
    for (const client of clients) client.stop();
    await app.close();
  });
  return (onCommand) => {
    const client = new SessionClient({ url, Socket: WebSocket, onCommand });
    clients.push(client);
    return client;
  };
}

test('client refuses insecure remote endpoints and credentials in URLs', () => {
  for (const url of ['ws://example.com/v2', 'wss://user:pass@example.com/v2',
    'wss://example.com/v2?token=x', 'wss://example.com/v2#token', 'wss://example.com/legacy']) {
    assert.throws(() => new SessionClient({ url, Socket: WebSocket }), /invalid_endpoint/);
  }
  assert.doesNotThrow(() => new SessionClient({ url: 'wss://example.com/v2', Socket: WebSocket }));
});

test('real clients create, join, grant, relay and revoke with correlated requests', async t => {
  const create = await fixture(t);
  const commands = [];
  const host = create(message => commands.push(message));
  const guest = create();
  await host.start('create');
  assert.equal(host.state, 'active');
  const invite = await host.request('invite');
  await guest.start('join', invite.token);
  assert.equal(guest.session.id, host.session.id);
  await assert.rejects(guest.request('command', { action: 'next' }), /forbidden/);
  await host.request('permissions', { memberId: guest.memberId, capabilities: ['next'] });
  await until(() => guest.session.members.find(m => m.id === guest.memberId).capabilities.includes('next'));
  await guest.request('command', { action: 'next' });
  await until(() => commands.length === 1);
  assert.equal(commands[0].action, 'next');
  await host.request('revoke', { memberId: guest.memberId });
  await until(() => guest.state === 'idle');
  assert.equal(guest.resumeToken, null);
  assert.equal(guest.session, null);
  await host.leave();
  assert.equal(host.state, 'idle');
});

test('host transport resumes after network loss without replaying commands', async t => {
  const create = await fixture(t);
  const commands = [];
  const host = create(message => commands.push(message));
  const guest = create();
  await host.start('create');
  const id = host.memberId;
  const sessionId = host.session.id;
  const invite = await host.request('invite');
  await guest.start('join', invite.token);
  await host.request('permissions', { memberId: guest.memberId, capabilities: ['next'] });
  await guest.request('command', { action: 'next' });
  await until(() => commands.length === 1);
  const firstSocket = host.socket;
  firstSocket.terminate();
  await until(() => host.state === 'reconnecting');
  await until(() => guest.session.members.some(m => m.id === id && !m.connected));
  await assert.rejects(guest.request('command', { action: 'next' }), /host_unavailable/);
  await until(() => host.state === 'active' && host.socket !== firstSocket);
  assert.equal(host.memberId, id);
  assert.equal(host.session.id, sessionId);
  assert.equal(commands.length, 1);
  await guest.request('command', { action: 'next' });
  await until(() => commands.length === 2);
  await host.leave();
  await until(() => guest.state === 'idle');
});

test('invalid invitation does not create a reconnect loop or persist a credential', async t => {
  const create = await fixture(t);
  const guest = create();
  await assert.rejects(guest.start('join', 'invalid'), /invalid_invite/);
  assert.equal(guest.state, 'idle');
  assert.equal(guest.resumeToken, null);
  assert.equal(guest.retryTimer, null);
});
