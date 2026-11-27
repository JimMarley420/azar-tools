const http = require('node:http');
const { randomBytes, randomUUID, createHash } = require('node:crypto');
const { WebSocket, WebSocketServer } = require('ws');

const CAPABILITIES = new Set(['next', 'start', 'stop']);
const OPERATIONS = new Set(['create', 'join', 'invite', 'snapshot', 'permissions', 'pause', 'revoke', 'command', 'leave']);
const digest = value => createHash('sha256').update(value).digest('hex');
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function createServer({
  now = Date.now,
  allowedOrigins = [],
  maxSessions = 64,
  maxConnections = 128,
  maxGuests = 8,
  maxInvites = 8,
  inviteTtlMs = 300_000,
  sessionTtlMs = 14_400_000,
} = {}) {
  const sessions = new Map();
  const invites = new Map();
  const clients = new Map();
  const origins = new Set(allowedOrigins);
  const server = http.createServer((req, res) => {
    res.writeHead(404, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
    res.end('Not found');
  });
  server.headersTimeout = 5000;
  server.requestTimeout = 10000;
  server.maxConnections = maxConnections * 2;
  const wss = new WebSocketServer({ noServer: true, maxPayload: 8192, perMessageDeflate: false });

  function send(client, message) {
    if (client.ws.readyState !== WebSocket.OPEN) return false;
    if (client.ws.bufferedAmount > 65536) {
      client.ws.terminate();
      return false;
    }
    client.ws.send(JSON.stringify(message), err => {
      if (err) client.ws.terminate();
    });
    return true;
  }

  function snapshot(room) {
    return {
      id: room.id,
      paused: room.paused,
      members: [...room.members.values()].map(member => ({
        id: member.id, role: member.role, capabilities: [...member.capabilities],
      })),
    };
  }

  function broadcast(room) {
    const event = { type: 'session', session: snapshot(room) };
    for (const member of room.members.values()) send(member, event);
  }

  function forgetInvite(key) {
    const invitation = invites.get(key);
    if (!invitation) return;
    invitation.room.invites.delete(key);
    invites.delete(key);
  }

  function pruneInvites(room) {
    for (const key of room.invites) {
      if (invites.get(key).expiresAt <= now()) forgetInvite(key);
    }
  }

  function detach(member) {
    const room = member.room;
    if (!room) return;
    member.room = null;
    member.role = null;
    member.capabilities.clear();
    member.joinDeadline = now() + 15000;
    room.members.delete(member.id);
    if (room.host === member) {
      sessions.delete(room.id);
      for (const key of room.invites) forgetInvite(key);
      for (const guest of room.members.values()) {
        guest.room = null;
        guest.role = null;
        guest.capabilities.clear();
        guest.joinDeadline = now() + 15000;
        send(guest, { type: 'session_closed' });
      }
      room.members.clear();
    } else {
      broadcast(room);
    }
  }

  function attach(member, room, role) {
    member.id = randomUUID();
    member.room = room;
    member.role = role;
    room.members.set(member.id, member);
    return { memberId: member.id, session: snapshot(room) };
  }

  function fail(code) {
    return { error: code };
  }

  function create(member) {
    if (member.room) return fail('already_joined');
    if (sessions.size >= maxSessions) return fail('capacity');
    const room = {
      id: randomUUID(), host: member, members: new Map(),
      invites: new Set(), paused: false, expiresAt: now() + sessionTtlMs,
    };
    sessions.set(room.id, room);
    return attach(member, room, 'host');
  }

  function join(member, message) {
    if (member.room) return fail('already_joined');
    if (typeof message.token !== 'string' || !/^[a-f0-9]{64}$/.test(message.token)) return fail('invalid_invite');
    const key = digest(message.token);
    const invitation = invites.get(key);
    if (!invitation) return fail('invalid_invite');
    const room = invitation.room;
    if (invitation.expiresAt <= now() || room.expiresAt <= now() || room.host.ws.readyState !== WebSocket.OPEN) {
      forgetInvite(key);
      return fail('invalid_invite');
    }
    if (room.members.size - 1 >= maxGuests) return fail('capacity');
    forgetInvite(key);
    const result = attach(member, room, 'guest');
    broadcast(room);
    return result;
  }

  function invite(room) {
    pruneInvites(room);
    if (room.invites.size >= maxInvites) return fail('capacity');
    const token = randomBytes(32).toString('hex');
    const key = digest(token);
    const expiresAt = Math.min(now() + inviteTtlMs, room.expiresAt);
    invites.set(key, { room, expiresAt });
    room.invites.add(key);
    return { token, expiresAt };
  }

  function guestFor(room, id) {
    const member = room.members.get(id);
    return member?.role === 'guest' ? member : null;
  }

  function setPermissions(room, message) {
    const guest = guestFor(room, message.memberId);
    if (!guest) return fail('unknown_member');
    const capabilities = message.capabilities;
    if (!Array.isArray(capabilities) || capabilities.length > CAPABILITIES.size ||
        capabilities.some(cap => !CAPABILITIES.has(cap))) return fail('invalid_capabilities');
    guest.capabilities = new Set(capabilities);
    broadcast(room);
    return {};
  }

  function command(member, message) {
    const room = member.room;
    if (member.role !== 'guest') return fail('forbidden');
    if (room.paused) return fail('paused');
    if (!CAPABILITIES.has(message.action) || !member.capabilities.has(message.action)) return fail('forbidden');
    if (!send(room.host, { type: 'command', action: message.action, memberId: member.id })) return fail('host_unavailable');
    return {};
  }

  function dispatch(member, message) {
    const { type } = message;
    if (!OPERATIONS.has(type)) return fail('unknown_operation');
    if (type === 'create') return create(member);
    if (type === 'join') return join(member, message);
    const room = member.room;
    if (!room) return fail('not_joined');
    if (room.expiresAt <= now()) {
      detach(room.host);
      return fail('not_joined');
    }
    if (type === 'snapshot') return { session: snapshot(room) };
    if (type === 'leave') { detach(member); return {}; }
    if (type === 'command') return command(member, message);
    if (member !== room.host) return fail('forbidden');
    switch (type) {
      case 'invite': return invite(room);
      case 'permissions': return setPermissions(room, message);
      case 'pause':
        if (typeof message.paused !== 'boolean') return fail('invalid_message');
        room.paused = message.paused;
        broadcast(room);
        return {};
      case 'revoke': {
        const guest = guestFor(room, message.memberId);
        if (!guest) return fail('unknown_member');
        detach(guest);
        send(guest, { type: 'revoked' });
        return {};
      }
      default: return fail('unknown_operation');
    }
  }

  function onMessage(member, data, binary) {
    if (member.ws.readyState !== WebSocket.OPEN) return;
    const time = now();
    if (time - member.windowStart >= 1000) {
      member.windowStart = time;
      member.requests = 0;
    }
    if (++member.requests > 40) {
      detach(member);
      member.ws.close(1008, 'Rate limit');
      return;
    }
    let message;
    try { message = binary ? null : JSON.parse(data.toString()); }
    catch { message = null; }
    if (!isObject(message) || typeof message.id !== 'string' ||
        !/^[a-zA-Z0-9_-]{1,64}$/.test(message.id) || typeof message.type !== 'string') {
      send(member, { type: 'error', code: 'invalid_message' });
      return;
    }
    const result = dispatch(member, message);
    send(member, result.error
      ? { type: 'error', id: message.id, code: result.error }
      : { type: 'result', id: message.id, ...result });
  }

  server.on('upgrade', (req, socket, head) => {
    if (req.url !== '/v2' || clients.size >= maxConnections ||
        (req.headers.origin !== undefined && !origins.has(req.headers.origin))) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws));
  });

  wss.on('connection', ws => {
    const member = {
      ws, id: null, role: null, room: null, capabilities: new Set(),
      joinDeadline: now() + 15000, windowStart: now(), requests: 0, alive: true,
    };
    clients.set(ws, member);
    ws.on('pong', () => { member.alive = true; });
    ws.on('message', (data, binary) => onMessage(member, data, binary));
    ws.on('error', () => ws.terminate());
    ws.on('close', () => {
      clients.delete(ws);
      detach(member);
    });
  });

  const sweep = setInterval(() => {
    for (const room of sessions.values()) {
      if (room.expiresAt <= now()) detach(room.host);
      else pruneInvites(room);
    }
    for (const member of clients.values()) {
      if (!member.alive || (!member.room && member.joinDeadline <= now())) {
        detach(member);
        member.ws.terminate();
      } else {
        member.alive = false;
        if (member.ws.readyState === WebSocket.OPEN) member.ws.ping();
      }
    }
  }, 15000);
  sweep.unref();

  return {
    listen(port = 4051) {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
          server.removeListener('error', reject);
          resolve();
        });
      });
    },
    address: () => server.address(),
    async close() {
      clearInterval(sweep);
      for (const ws of clients.keys()) ws.terminate();
      await new Promise(resolve => wss.close(resolve));
      if (server.listening) await new Promise(resolve => server.close(resolve));
    },
  };
}

if (require.main === module) {
  const app = createServer();
  app.listen(Number(process.env.V2_PORT ?? 4051)).then(() => {
    console.log('v2 development relay listening on 127.0.0.1:' + app.address().port);
  }).catch(err => {
    console.error('v2 relay startup failed:', err.message);
    process.exitCode = 1;
  });
}

module.exports = { createServer };
