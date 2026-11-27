const http = require('node:http');
const { randomBytes, randomUUID, createHash } = require('node:crypto');
const { WebSocket, WebSocketServer } = require('ws');

const CAPABILITIES = new Set(['next', 'start', 'stop', 'message', 'spotify_request']);
const SPOTIFY_ACTIONS = new Set(['play', 'pause', 'next', 'previous', 'track']);
const OPERATIONS = new Set(['create', 'join', 'resume', 'invite', 'snapshot', 'permissions', 'pause', 'revoke', 'command', 'leave', 'spotify_ready', 'spotify_decide']);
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
  resumeTtlMs = 60_000,
} = {}) {
  const sessions = new Map();
  const invites = new Map();
  const resumes = new Map();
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
    if (client.ws?.readyState !== WebSocket.OPEN) return false;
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
      spotifyReady: room.spotifyReady,
      members: [...room.members.values()].map(member => ({
        id: member.id, role: member.role, connected: member.ws?.readyState === WebSocket.OPEN,
        capabilities: [...member.capabilities],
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

  function clearMembership(member) {
    resumes.delete(member.resumeKey);
    member.resumeKey = null;
    member.resumeDeadline = null;
    member.room = null;
    member.role = null;
    member.capabilities.clear();
    member.lastMessageAt = null;
    member.lastSpotifyAt = null;
    member.joinDeadline = now() + 15000;
  }

  function detach(member) {
    const room = member.room;
    if (!room) return;
    room.spotifyRequests.delete(member.id);
    clearMembership(member);
    room.members.delete(member.id);
    if (room.host === member) {
      sessions.delete(room.id);
      for (const key of room.invites) forgetInvite(key);
      for (const guest of room.members.values()) {
        clearMembership(guest);
        send(guest, { type: 'session_closed' });
      }
      room.members.clear();
    } else {
      broadcast(room);
    }
  }

  function suspend(member) {
    member.ws = null;
    if (!member.room) return;
    member.resumeDeadline = Math.min(now() + resumeTtlMs, member.room.expiresAt);
    if (member === member.room.host) resetSpotify(member.room);
    else member.room.spotifyRequests.delete(member.id);
    broadcast(member.room);
  }

  function expired(member) {
    return member.resumeDeadline !== null && member.resumeDeadline <= now();
  }

  function pruneRoom(room) {
    if (room.expiresAt <= now() || expired(room.host)) {
      detach(room.host);
      return false;
    }
    for (const member of room.members.values()) {
      if (expired(member)) detach(member);
    }
    pruneInvites(room);
    for (const [id, request] of room.spotifyRequests) {
      if (request.expiresAt <= now()) room.spotifyRequests.delete(id);
    }
    return true;
  }

  function attach(member, room, role) {
    member.id = randomUUID();
    member.room = room;
    member.role = role;
    const resumeToken = randomBytes(32).toString('hex');
    member.resumeKey = digest(resumeToken);
    resumes.set(member.resumeKey, member);
    room.members.set(member.id, member);
    return { memberId: member.id, resumeToken, session: snapshot(room) };
  }

  function resume(member, message) {
    if (member.room) return fail('already_joined');
    if (typeof message.token !== 'string' || !/^[a-f0-9]{64}$/.test(message.token)) return fail('invalid_resume');
    const key = digest(message.token);
    const old = resumes.get(key);
    if (!old || !old.room || !pruneRoom(old.room) || !old.room ||
        old.ws !== null || old.resumeDeadline === null) return fail('invalid_resume');
    const room = old.room;
    member.id = old.id;
    member.room = room;
    member.role = old.role;
    member.capabilities = new Set(old.capabilities);
    member.lastMessageAt = old.lastMessageAt;
    member.lastSpotifyAt = old.lastSpotifyAt;
    member.resumeKey = key;
    member.resumeDeadline = null;
    room.members.set(member.id, member);
    if (room.host === old) room.host = member;
    resumes.set(key, member);
    old.room = null;
    old.resumeKey = null;
    old.resumeDeadline = null;
    broadcast(room);
    return { memberId: member.id, session: snapshot(room) };
  }

  function fail(code) {
    return { error: code };
  }

  function create(member) {
    if (member.room) return fail('already_joined');
    for (const room of sessions.values()) pruneRoom(room);
    if (sessions.size >= maxSessions) return fail('capacity');
    const room = {
      id: randomUUID(), host: member, members: new Map(),
      invites: new Set(), paused: false, expiresAt: now() + sessionTtlMs,
      spotifyReady: false, spotifyRequests: new Map(),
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
    if (!pruneRoom(room) || invitation.expiresAt <= now()) {
      forgetInvite(key);
      return fail('invalid_invite');
    }
    if (room.host.ws?.readyState !== WebSocket.OPEN) return fail('host_unavailable');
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
    if (!guest.capabilities.has('spotify_request')) room.spotifyRequests.delete(guest.id);
    broadcast(room);
    return {};
  }

  function resetSpotify(room) {
    room.spotifyReady = false;
    room.spotifyRequests.clear();
  }

  function spotifyRequest(member, message) {
    const room = member.room;
    if (!SPOTIFY_ACTIONS.has(message.operation)) return fail('spotify_action');
    const track = message.operation === 'track';
    if (track && (typeof message.query !== 'string' || message.query.length > 120 ||
        !message.query.trim() || /[\x00-\x1f\x7f-\x9f]/.test(message.query))) return fail('spotify_query');
    if (!room.spotifyReady || room.host.ws?.readyState !== WebSocket.OPEN) return fail('spotify_unavailable');
    if (member.lastSpotifyAt !== null && now() - member.lastSpotifyAt < 5000) return fail('spotify_request_rate');
    if (room.spotifyRequests.has(member.id)) return fail('spotify_pending');
    const request = { requestId: randomUUID(), operation: message.operation, expiresAt: now() + (track ? 90000 : 30000) };
    const event = { type: 'command', action: 'spotify_request', memberId: member.id,
      requestId: request.requestId, operation: request.operation };
    if (track) event.query = message.query.trim();
    if (!send(room.host, event)) return fail('host_unavailable');
    room.spotifyRequests.set(member.id, request);
    member.lastSpotifyAt = now();
    return {};
  }

  function spotifyDecision(room, message) {
    if (typeof message.accept !== 'boolean') return fail('invalid_message');
    const guest = guestFor(room, message.memberId);
    const request = room.spotifyRequests.get(message.memberId);
    if (!room.spotifyReady || room.paused || !guest || guest.ws?.readyState !== WebSocket.OPEN ||
        !guest.capabilities.has('spotify_request') || !request || request.requestId !== message.requestId ||
        request.expiresAt <= now()) return fail('spotify_request_gone');
    room.spotifyRequests.delete(guest.id);
    return message.accept ? { operation: request.operation } : {};
  }

  function command(member, message) {
    const room = member.room;
    if (member.role !== 'guest') return fail('forbidden');
    if (room.paused) return fail('paused');
    if (!CAPABILITIES.has(message.action) || !member.capabilities.has(message.action)) return fail('forbidden');
    if (message.action === 'spotify_request') return spotifyRequest(member, message);
    const event = { type: 'command', action: message.action, memberId: member.id };
    if (message.action === 'message') {
      if (typeof message.text !== 'string' || message.text.length > 240 ||
          !message.text.trim() || /[\x00-\x1f\x7f-\x9f]/.test(message.text)) return fail('invalid_text');
      if (member.lastMessageAt !== null && now() - member.lastMessageAt < 2000) return fail('message_rate');
      event.text = message.text.trim();
    }
    if (!send(room.host, event)) return fail('host_unavailable');
    if (message.action === 'message') member.lastMessageAt = now();
    return {};
  }

  function dispatch(member, message) {
    const { type } = message;
    if (!OPERATIONS.has(type)) return fail('unknown_operation');
    if (type === 'create') return create(member);
    if (type === 'join') return join(member, message);
    if (type === 'resume') return resume(member, message);
    const room = member.room;
    if (!room) return fail('not_joined');
    if (!pruneRoom(room) || !member.room) return fail('not_joined');
    if (type === 'snapshot') return { session: snapshot(room) };
    if (type === 'leave') { detach(member); return {}; }
    if (type === 'command') return command(member, message);
    if (member !== room.host) return fail('forbidden');
    switch (type) {
      case 'invite': return invite(room);
      case 'permissions': return setPermissions(room, message);
      case 'spotify_ready':
        if (typeof message.ready !== 'boolean') return fail('invalid_message');
        if (message.ready && room.paused) return fail('paused');
        if (message.ready) room.spotifyReady = true;
        else resetSpotify(room);
        broadcast(room);
        return {};
      case 'spotify_decide': return spotifyDecision(room, message);
      case 'pause':
        if (typeof message.paused !== 'boolean') return fail('invalid_message');
        room.paused = message.paused;
        if (room.paused) resetSpotify(room);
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
    if (member.ws?.readyState !== WebSocket.OPEN) return;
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
      ws, id: null, role: null, room: null, capabilities: new Set(), lastMessageAt: null, lastSpotifyAt: null,
      resumeKey: null, resumeDeadline: null,
      joinDeadline: now() + 15000, windowStart: now(), requests: 0, alive: true,
    };
    clients.set(ws, member);
    ws.on('pong', () => { member.alive = true; });
    ws.on('message', (data, binary) => onMessage(member, data, binary));
    ws.on('error', () => ws.terminate());
    ws.on('close', () => {
      clients.delete(ws);
      suspend(member);
    });
  });

  const sweep = setInterval(() => {
    for (const room of sessions.values()) pruneRoom(room);
    for (const member of clients.values()) {
      if (!member.alive || (!member.room && member.joinDeadline <= now())) {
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
  const allowedOrigins = (process.env.V2_ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
  const app = createServer({ allowedOrigins });
  app.listen(Number(process.env.V2_PORT ?? 4051)).then(() => {
    console.log('v2 development relay listening on 127.0.0.1:' + app.address().port);
  }).catch(err => {
    console.error('v2 relay startup failed:', err.message);
    process.exitCode = 1;
  });
}

module.exports = { createServer };
