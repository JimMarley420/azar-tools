const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const extension = path.join(__dirname, '..', 'extension');
const tick = () => new Promise(resolve => setImmediate(resolve));

function event() {
  const listeners = [];
  return {
    addListener: fn => listeners.push(fn),
    emit: value => listeners.forEach(fn => fn(value)),
  };
}
function element() {
  return {
    children: [], dataset: {}, value: '', textContent: '', type: '', hidden: false,
    disabled: false, checked: false,
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    removeAttribute(name) { delete this[name]; },
    remove() { this.removed = true; },
    addEventListener(type, fn) { this['on' + type] = fn; },
  };
}
function load(name, context) {
  const html = fs.readFileSync(path.join(extension, name + '.html'), 'utf8');
  const ids = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(match => [match[1], element()]));
  if (ids.has('endpoint')) ids.get('endpoint').value = html.match(/<input\b[^>]*\bid="endpoint"[^>]*\bvalue="([^"]+)"/)[1];
  const translated = [...html.matchAll(/<([a-z][a-z0-9]*)\b([^<>]*data-i18n="([^"]+)"[^<>]*)>([^<]+)<\/\1>/g)].map(match => {
    const id = match[2].match(/\bid="([^"]+)"/)?.[1];
    const node = id ? ids.get(id) : element();
    node.dataset.i18n = match[3];
    node.textContent = match[4];
    return node;
  });
  const document = {
    getElementById(id) {
      assert.ok(ids.has(id), 'Unknown element: ' + id);
      return ids.get(id);
    },
    createElement: element,
    documentElement: {},
    querySelectorAll(selector) { assert.equal(selector, '[data-i18n]'); return translated; },
  };
  const sandbox = vm.createContext({ document, URL, URLSearchParams, setTimeout, clearTimeout, AbortController, AbortSignal, TextEncoder, btoa, ...context });
  vm.runInContext(fs.readFileSync(path.join(extension, 'session-language.js'), 'utf8'), sandbox);
  sandbox.chrome.runtime ??= { id: 'test' };
  sandbox.fetch ??= async () => { throw new Error('Unexpected Spotify request'); };
  sandbox.crypto ??= require('node:crypto').webcrypto;
  vm.runInContext(fs.readFileSync(path.join(extension, 'session-spotify.js'), 'utf8'), sandbox);
  vm.runInContext(fs.readFileSync(path.join(extension, name + '.js'), 'utf8'), sandbox);
  return id => document.getElementById(id);
}

async function host(t, speechWindow = {}, spotifyContext = {}, localRelay = false) {
  const guest = { id: 'guest-123', role: 'guest', connected: true, capabilities: [] };
  const session = { id: 'room', paused: false, spotifyReady: false, members: [guest] };
  const requests = [], commands = [], audio = [], clipboard = [], countryMessages = [];
  const port = {
    onDisconnect: event(), onMessage: event(),
    postMessage: msg => msg.action === 'country' || msg.type === 'country_cancel' ? countryMessages.push(JSON.parse(JSON.stringify(msg))) : msg.type === 'command' ? commands.push(msg.action) : audio.push(msg),
    disconnect() { this.onDisconnect.emit(); },
  };
  let client;
  class FakeClient {
    constructor(options) { this.options = options; client = this; }
    publish(state = 'active') {
      this.options.onState({ state, session: state === 'idle' ? null : session });
    }
    async start() { this.publish('connecting'); this.publish(); }
    request(type, payload) {
      if (type === 'spotify_ready') {
        session.spotifyReady = payload.ready;
        queueMicrotask(() => this.publish());
        return Promise.resolve({});
      }
      return new Promise((resolve, reject) => requests.push({ type, payload, resolve, reject }));
    }
    async leave() { this.publish('idle'); }
    stop() { this.publish('idle'); }
    command(action = 'next', text) { this.options.onCommand({ action, memberId: guest.id, text }); }
    country(country) { this.options.onCommand({ action: 'country', memberId: guest.id, country }); }
    spotifyRequest(operation, requestId = '00000000-0000-4000-8000-000000000001', query) {
      this.options.onCommand({ action: 'spotify_request', memberId: guest.id, operation, requestId, query });
    }
  }
  const $ = load('session-host', {
    location: { search: '?tab=7' },
    window: { addEventListener() {}, ...speechWindow },
    navigator: { clipboard: { async writeText(value) { clipboard.push(value); } } },
    chrome: {
      tabs: {
        async get(id) { assert.equal(id, 7); return { url: 'https://azarlive.com/' }; },
        connect() { queueMicrotask(() => port.onMessage.emit({ type: 'ready' })); return port; },
      },
      storage: { local: { async get() { return { connected: false }; } } },
      ...spotifyContext.chrome,
    },
    fetch: spotifyContext.fetch,
    SessionClient: FakeClient,
  });
  await tick();
  assert.equal($('create').disabled, false);
  if (localRelay) $('endpoint').value = 'ws://127.0.0.1:4051/v2';
  await $('create').onclick();
  assert.equal(client.options.url, localRelay ? 'ws://127.0.0.1:4051/v2' : 'wss://relay-azar.jimmy-marley.space/v2');
  t.after(() => client.stop());
  // The first guest's first checkbox represents the next action.
  const row = $('members').children[0];
  const checkbox = row.children[2].children[0].children[0];
  return { $, client, guest, session, requests, commands, row, checkbox, audio, port, clipboard, countryMessages };
}

test('launcher rejects unrelated sites and opens the selected Azar tab', async () => {
  for (const [url, allowed] of [['https://azarlive.com.evil.test/', false], ['https://azarlive.com/', true]]) {
    const opened = [];
    const $ = load('launcher', {
      chrome: {
        tabs: { async query() { return [{ id: 7, url }]; }, async create(arg) { opened.push(arg.url); } },
        storage: { local: { async get() { return { connected: false }; } } },
        runtime: { getURL: name => 'chrome-extension://test/' + name },
      },
      window: { close() {} },
    });
    // The fake element starts enabled; HTML supplies the initial disabled attribute.
    $('open-session').disabled = true;
    await tick();
    assert.equal($('open-session').disabled, !allowed);
    await $('open-session').onclick();
    assert.deepEqual(opened, allowed ? ['chrome-extension://test/session-host.html?tab=7'] : []);
  }
});

test('permissions deny by default, wait for acknowledgement and revoke locally before reply', async t => {
  const { $, client, guest, requests, commands, row, checkbox } = await host(t);
  client.command();
  assert.deepEqual(commands, []);
  checkbox.checked = true;
  checkbox.onchange();
  assert.equal(requests[0].type, 'permissions');
  assert.equal(requests[0].payload.capabilities.join(','), 'next');
  guest.capabilities = ['next'];
  client.publish();
  client.command();
  assert.deepEqual(commands, []);
  requests.shift().resolve({});
  await tick();
  assert.equal($('members').children[0], row);
  assert.equal(checkbox.checked, true);
  client.command();
  assert.deepEqual(commands, ['next']);
  checkbox.checked = false;
  checkbox.onchange();
  client.command();
  assert.deepEqual(commands, ['next']);
  requests.shift().reject(new Error('request_timeout'));
  await tick();
  assert.equal(checkbox.checked, false);
  client.command();
  assert.deepEqual(commands, ['next']);
});

test('pause blocks immediately during an invitation request and failed resume remains paused', async t => {
  const { $, client, guest, session, requests, commands, checkbox } = await host(t);
  checkbox.checked = true;
  checkbox.onchange();
  guest.capabilities = ['next'];
  client.publish();
  requests.shift().resolve({});
  await tick();
  const invite = $('invite').onclick();
  assert.equal($('pause').disabled, false);
  const pause = $('pause').onclick();
  client.command();
  assert.deepEqual(commands, []);
  assert.deepEqual(requests.map(r => r.type), ['invite', 'pause']);
  session.paused = true;
  client.publish();
  requests.pop().resolve({});
  await pause;
  requests.shift().resolve({ token: 'secret', expiresAt: Date.now() + 60000 });
  await invite;
  assert.equal($('token').type, 'password');
  assert.equal($('invitation').hidden, false);
  const resume = $('pause').onclick();
  session.paused = false;
  client.publish();
  client.command();
  assert.deepEqual(commands, []);
  requests.shift().reject(new Error('request_timeout'));
  await resume;
  client.command();
  assert.deepEqual(commands, []);
  assert.equal($('status').textContent, 'Contrôle suspendu');
  client.publish('reconnecting');
  assert.equal($('token').value, '');
  assert.equal($('invitation').hidden, true);
  await $('leave').onclick();
  assert.equal($('status').textContent, 'Hors ligne');
});

test('host opens directly to connection controls without reading or writing guide preferences', async () => {
  const html = fs.readFileSync(path.join(extension, 'session-host.html'), 'utf8');
  assert.doesNotMatch(html, /id="(?:guide|dismiss-guide|show-guide|guide-feedback)"/);
  for (const dismissed of [undefined, false, true]) {
    const reads = [], writes = [];
    const $ = load('session-host', {
      location: { search: '?tab=7' },
      window: { addEventListener() {} },
      chrome: {
        tabs: { async get() { return { url: 'https://azarlive.com/' }; } },
        storage: { local: {
          async get(key) {
            reads.push(key);
            return { v2GuideDismissed: dismissed };
          },
          async set(values) { writes.push(values); },
        } },
      },
    });
    await tick();
    assert.equal($('create').disabled, false);
    assert.equal($('status').textContent, 'Hors ligne');
    assert.ok(!reads.includes('v2GuideDismissed'));
    assert.deepEqual(writes, []);
  }
});

test('connection controls remain available when preference storage fails', async () => {
  const $ = load('session-host', {
    location: { search: '?tab=7' },
    window: { addEventListener() {} },
    chrome: {
      tabs: { async get() { return { url: 'https://azarlive.com/' }; } },
      storage: { local: {
        async get(key) { if (key === 'connected') return {}; throw new Error('read failed'); },
        async set() { throw new Error('write failed'); },
      } },
    },
  });
  await tick();
  assert.equal($('create').disabled, false);
});

test('English host state preserves French fallback on invalid settings', async () => {
  for (const [language, expected] of [['en', 'Offline'], ['invalid', 'Hors ligne']]) {
    const $ = load('session-host', {
      location: { search: '?tab=7' },
      window: { addEventListener() {} },
      chrome: {
        tabs: { async get() { return { url: 'https://azarlive.com/' }; } },
        storage: { local: { async get(key) { return key === 'v2Language' ? { v2Language: language } : {}; } } },
      },
    });
    await tick();
    assert.equal($('status').textContent, expected);
    assert.equal($('create').textContent, language === 'en' ? 'Create session' : 'Créer la session');
    assert.equal($('target').textContent, language === 'en' ? 'Azar tab selected' : 'Onglet Azar sélectionné');
    assert.equal($('create').disabled, false);
  }
});

test('all static translation references resolve in both languages', () => {
  const sandbox = vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(extension, 'session-language.js'), 'utf8'), sandbox);
  for (const page of ['launcher', 'session-host']) {
    const html = fs.readFileSync(path.join(extension, page + '.html'), 'utf8');
    const references = [...html.matchAll(/data-i18n="([^"]+)"/g)].map(m => m[1]);
    assert.ok(references.length > 5);
    for (const key of references) {
      for (const language of ['fr', 'en']) {
        assert.ok(vm.runInContext(`SessionLanguage.text(${JSON.stringify(language)}, ${JSON.stringify(key)})`, sandbox).length);
      }
    }
  }
});

test('launcher saves only the selected language and applies it on next open', async () => {
  const stored = {};
  const writes = [];
  let reloads = 0;
  const context = {
    location: { reload() { reloads++; } },
    window: { close() {} },
    chrome: {
      tabs: { async query() { return [{ id: 7, url: 'https://azarlive.com/' }]; } },
      storage: { local: {
        async get(key) { return { [key]: stored[key] }; },
        async set(values) { writes.push(JSON.parse(JSON.stringify(values))); Object.assign(stored, values); },
      } },
    },
  };
  let $ = load('launcher', context);
  await tick();
  assert.equal($('language').value, 'fr');
  $('language').value = 'en';
  await $('language').onchange();
  assert.equal(reloads, 1);
  assert.deepEqual(writes, [{ v2Language: 'en' }]);
  $ = load('launcher', context);
  await tick();
  assert.equal($('language').value, 'en');
  assert.equal($('open-session').textContent, 'Open session');
  assert.equal($('target-status').textContent, 'Azar tab selected.');
});

test('private messages are opt-in, displayed as text only and cleared on revocation or pause', async t => {
  const { $, client, guest, session, requests, commands, row } = await host(t);
  const text = '<img src=x onerror=alert(1)>';
  client.command('message', text);
  assert.equal($('private-message-panel').hidden, true);
  const checkbox = row.children[2].children[3].children[0];
  checkbox.checked = true;
  checkbox.onchange();
  guest.capabilities = ['message'];
  client.publish();
  client.command('message', text);
  assert.equal($('private-message-panel').hidden, true);
  requests.shift().resolve({});
  await tick();
  client.command('message', text);
  assert.equal($('private-message').textContent, text);
  assert.equal($('private-message-panel').hidden, false);
  assert.deepEqual(commands, []);
  $('dismiss-message').onclick();
  assert.equal($('private-message-panel').hidden, true);
  client.command('message', 'another');
  checkbox.checked = false;
  checkbox.onchange();
  assert.equal($('private-message').textContent, '');
  assert.equal($('private-message-panel').hidden, true);
  requests.shift().reject(new Error('request_timeout'));
  await tick();
  client.command('message', text);
  assert.equal($('private-message-panel').hidden, true);
  checkbox.checked = true;
  checkbox.onchange();
  requests.shift().resolve({});
  await tick();
  client.command('message', text);
  assert.equal($('private-message-panel').hidden, false);
  session.paused = true;
  client.publish();
  assert.equal($('private-message').textContent, '');
  assert.deepEqual(commands, []);
});

test('local speech is opt-in and manual, rejects cloud voices, cancels and never forwards audio', async t => {
  const spoken = [];
  let cancels = 0;
  let voices = [{ lang: 'fr-FR', localService: false }];
  const synth = {
    getVoices: () => voices,
    speak: item => spoken.push(item),
    cancel: () => { cancels++; },
  };
  const { $, client, guest, session, requests, commands, row } = await host(t, {
    speechSynthesis: synth,
    SpeechSynthesisUtterance: class { constructor(text) { this.text = text; } },
  });
  const grant = row.children[2].children[3].children[0];
  grant.checked = true;
  grant.onchange();
  guest.capabilities = ['message'];
  client.publish();
  requests.shift().resolve({});
  await tick();
  client.command('message', 'first');
  assert.equal($('read-message').hidden, true);
  $('read-message').onclick();
  assert.equal(spoken.length, 0);
  $('speech-enabled').checked = true;
  $('speech-enabled').onchange();
  assert.equal($('read-message').hidden, false);
  $('read-message').onclick();
  assert.equal(spoken.length, 0);
  assert.match($('speech-feedback').textContent, /Aucune voix locale/);
  const local = { lang: 'fr-CH', localService: true };
  voices = [...voices, local];
  $('read-message').onclick();
  assert.equal(spoken.length, 1);
  assert.equal(spoken[0].voice, local);
  assert.equal(spoken[0].text, 'first');
  assert.equal($('stop-speech').hidden, false);
  $('read-message').onclick();
  assert.equal(spoken.length, 1);
  client.command('message', 'second');
  assert.equal(cancels, 1);
  assert.equal(spoken.length, 1);
  $('read-message').onclick();
  assert.equal(spoken[1].text, 'second');
  spoken[0].onend({ type: 'end' });
  assert.equal($('stop-speech').hidden, false);
  $('stop-speech').onclick();
  assert.equal(cancels, 2);
  $('read-message').onclick();
  session.paused = true;
  client.publish();
  assert.equal(cancels, 3);
  assert.equal($('read-message').hidden, true);
  assert.equal($('private-message').textContent, '');
  $('read-message').onclick();
  assert.equal(spoken.length, 3);
  assert.deepEqual(commands, []);
  session.paused = false;
  client.publish();
  client.command('message', 'third');
  assert.equal($('speech-enabled').checked, false);
  $('read-message').onclick();
  assert.equal(spoken.length, 3);
  $('speech-enabled').checked = true;
  $('speech-enabled').onchange();
  $('read-message').onclick();
  assert.equal(spoken.length, 4);
  $('speech-enabled').checked = false;
  $('speech-enabled').onchange();
  assert.equal(cancels, 4);
  assert.equal($('read-message').hidden, true);
  assert.equal($('private-message').textContent, 'third');
  await $('leave').onclick();
  assert.equal($('speech-enabled').checked, false);
});

test('speech controls are unavailable when synthesis is unsupported', async t => {
  const { $ } = await host(t);
  assert.equal($('speech-option').hidden, true);
  assert.equal($('read-message').hidden, true);
});

test('Spotify host controls are opt-in and authorization is discarded on pause', async t => {
  const calls = [];
  const redirect = 'https://test.chromiumapp.org/spotify';
  let prompts = 0;
  const { $, client, session, requests, commands } = await host(t, {}, {
    chrome: {
      runtime: { id: 'test' },
      permissions: { async request() { prompts++; return true; } },
      identity: {
        getRedirectURL: () => redirect,
        async launchWebAuthFlow({ url }) {
          const state = new URL(url).searchParams.get('state');
          return redirect + '?code=valid&state=' + state;
        },
      },
    },
    fetch: async (url, options) => {
      calls.push({ url, options });
      return url.endsWith('/api/token') ?
        { ok: true, json: async () => ({ access_token: 'local-token', token_type: 'Bearer', expires_in: 60, scope: 'user-modify-playback-state' }) } :
        { ok: true, status: 204 };
    },
  });
  assert.equal($('spotify-player').hidden, true);
  assert.equal(prompts, 0);
  $('spotify-client-id').value = 'a'.repeat(32);
  await $('spotify-connect').onclick();
  assert.equal(prompts, 1);
  assert.equal($('spotify-player').hidden, false);
  assert.equal($('spotify-redirect').value, redirect);
  await $('spotify-next').onclick();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url, 'https://api.spotify.com/v1/me/player/next');
  client.command('spotify-next');
  assert.deepEqual(commands, []);
  const pause = $('pause').onclick();
  assert.equal($('spotify-player').hidden, true);
  await $('spotify-next').onclick();
  assert.equal(calls.length, 2);
  session.paused = true;
  client.publish();
  requests.shift().resolve({});
  await pause;
  // A local pause remains authoritative until the host explicitly resumes.
  assert.equal($('spotify-connect').disabled, true);
  const resume = $('pause').onclick();
  assert.equal(requests[0].type, 'pause');
  assert.equal(requests[0].payload.paused, false);
  session.paused = false;
  client.publish();
  assert.equal($('spotify-connect').disabled, true);
  assert.equal($('spotify-player').hidden, true);
  requests.shift().resolve({});
  await resume;
  assert.equal($('spotify-player').hidden, true);
  assert.equal($('spotify-connect').disabled, false);
  assert.equal(calls.length, 2);
  await $('leave').onclick();
  assert.equal($('spotify-settings').hidden, true);
});

test('guest Spotify requests never execute without host approval and a fresh relay decision', async t => {
  const calls = [];
  const redirect = 'https://test.chromiumapp.org/spotify';
  const { $, client, guest, row, session, requests, commands } = await host(t, {}, {
    chrome: {
      runtime: { id: 'test' },
      permissions: { async request() { return true; } },
      identity: {
        getRedirectURL: () => redirect,
        async launchWebAuthFlow({ url }) {
          return redirect + '?code=valid&state=' + new URL(url).searchParams.get('state');
        },
      },
    },
    fetch: async (url) => {
      calls.push(url);
      return url.endsWith('/api/token')
        ? { ok: true, json: async () => ({ access_token: 'local-token', token_type: 'Bearer', expires_in: 60, scope: 'user-modify-playback-state' }) }
        : { ok: true, status: 204 };
    },
  });
  const checkbox = row.children[2].children[4].children[0];
  assert.equal(checkbox.disabled, true);
  $('spotify-client-id').value = 'a'.repeat(32);
  await $('spotify-connect').onclick();
  assert.equal(session.spotifyReady, true);
  assert.equal(checkbox.disabled, false);
  client.spotifyRequest('next');
  assert.equal($('spotify-requests').hidden, true);
  checkbox.checked = true;
  const grant = checkbox.onchange();
  guest.capabilities = ['spotify_request'];
  client.publish();
  requests.shift().resolve({});
  await grant;
  await tick();
  client.spotifyRequest('arbitrary');
  assert.equal($('spotify-requests').hidden, true);
  client.spotifyRequest('next');
  assert.equal($('spotify-requests').hidden, false);
  assert.equal(calls.length, 1);
  const decline = $('spotify-request-refuse').onclick();
  const denied = requests.shift();
  assert.equal(denied.type, 'spotify_decide');
  assert.equal(denied.payload.accept, false);
  denied.resolve({});
  await decline;
  assert.equal(calls.length, 1);
  client.spotifyRequest('play');
  const accept = $('spotify-request-accept').onclick();
  const approved = requests.shift();
  assert.equal(approved.payload.accept, true);
  assert.equal(calls.length, 1);
  approved.resolve({ operation: 'play' });
  await accept;
  assert.deepEqual(calls.slice(1), ['https://api.spotify.com/v1/me/player/play']);
  client.spotifyRequest('next');
  const stale = $('spotify-request-accept').onclick();
  const decision = requests.shift();
  guest.capabilities = [];
  client.publish();
  decision.resolve({ operation: 'next' });
  await stale;
  assert.equal(calls.length, 2);
  assert.equal($('spotify-requests').hidden, true);
  guest.capabilities = ['spotify_request'];
  client.publish();
  client.spotifyRequest('pause');
  assert.equal($('spotify-requests').hidden, false);
  $('spotify-disconnect').onclick();
  assert.equal($('spotify-requests').hidden, true);
  assert.equal(session.spotifyReady, false);
  assert.deepEqual(commands, []);
});

test('track search requires a host gesture, and only a selected result can be queued after relay approval', async t => {
  const calls = [];
  const redirect = 'https://test.chromiumapp.org/spotify';
  const uri = 'spotify:track:' + 'a'.repeat(22);
  const { $, client, guest, row, requests } = await host(t, {}, {
    chrome: {
      runtime: { id: 'test' },
      permissions: { async request() { return true; } },
      identity: {
        getRedirectURL: () => redirect,
        async launchWebAuthFlow({ url }) {
          return redirect + '?code=valid&state=' + new URL(url).searchParams.get('state');
        },
      },
    },
    fetch: async (url) => {
      calls.push(url);
      if (url.endsWith('/api/token')) return { ok: true, json: async () => ({ access_token: 'local-token', token_type: 'Bearer', expires_in: 60, scope: 'user-modify-playback-state' }) };
      if (url.includes('/search?')) return { ok: true, status: 200, json: async () => ({ tracks: { items: [
        { uri, name: 'Song <text>', artists: [{ name: 'Artist' }] },
      ] } }) };
      return { ok: true, status: 204 };
    },
  });
  const checkbox = row.children[2].children[4].children[0];
  $('spotify-client-id').value = 'a'.repeat(32);
  await $('spotify-connect').onclick();
  checkbox.checked = true;
  checkbox.onchange();
  guest.capabilities = ['spotify_request'];
  client.publish();
  requests.shift().resolve({});
  await tick();
  client.spotifyRequest('track', undefined, 'Song & Artist');
  assert.equal($('spotify-track-query').textContent, 'Song & Artist');
  assert.equal(calls.length, 1);
  assert.equal($('spotify-request-accept').disabled, true);
  await $('spotify-request-accept').onclick();
  assert.equal(requests.length, 0);
  await $('spotify-track-search').onclick();
  assert.equal(calls.length, 2);
  assert.equal(new URL(calls[1]).searchParams.get('q'), 'Song & Artist');
  assert.equal($('spotify-track-results').children[1].textContent, 'Song <text> — Artist');
  assert.equal($('spotify-request-accept').disabled, true);
  assert.equal($('spotify-track-link').hidden, true);
  $('spotify-track-results').value = uri;
  $('spotify-track-results').onchange();
  assert.equal($('spotify-request-accept').disabled, false);
  assert.equal($('spotify-track-link').href, 'https://open.spotify.com/track/' + 'a'.repeat(22));
  $('spotify-track-results').value = 'spotify:track:' + 'b'.repeat(22);
  await $('spotify-request-accept').onclick();
  assert.equal(requests.length, 0);
  $('spotify-track-results').value = uri;
  const accept = $('spotify-request-accept').onclick();
  const decision = requests.shift();
  assert.equal(decision.type, 'spotify_decide');
  assert.equal(Object.hasOwn(decision.payload, 'uri'), false);
  assert.equal(calls.length, 2);
  decision.resolve({ operation: 'track' });
  await accept;
  assert.equal(new URL(calls[2]).pathname, '/v1/me/player/queue');
  assert.equal(new URL(calls[2]).searchParams.get('uri'), uri);
  client.spotifyRequest('track', undefined, 'Another song');
  await $('spotify-track-search').onclick();
  $('spotify-track-results').value = uri;
  $('spotify-track-results').onchange();
  const stale = $('spotify-request-accept').onclick();
  const revoked = requests.shift();
  guest.capabilities = [];
  client.publish();
  revoked.resolve({ operation: 'track' });
  await stale;
  assert.equal(calls.length, 4);
  assert.equal($('spotify-track-search-panel').hidden, true);
});

test('audio routing is host-only, explicitly enabled and stopped on local pause without replay', async t => {
  const { $, client, session, requests, audio, port, commands } = await host(t);
  assert.equal($('audio-active').hidden, true);
  assert.deepEqual(audio, []);
  await $('audio-apply').onclick();
  assert.deepEqual(audio, []);
  $('audio-enable').onclick();
  const list = audio.shift();
  assert.equal(list.type, 'audio_list');
  port.onMessage.emit({ type: 'audio_result', id: list.id, outputs: [{ id: '', label: '' }, { id: 'headset', label: 'Headset' }] });
  assert.equal($('audio-apply').disabled, true);
  $('audio-output').value = 'headset';
  $('audio-output').onchange();
  assert.equal($('audio-apply').disabled, false);
  $('audio-apply').onclick();
  const route = audio.shift();
  assert.equal(route.type, 'audio_route');
  assert.equal(route.output, 'headset');
  port.onMessage.emit({ type: 'audio_result', id: route.id, count: 1 });
  assert.equal($('audio-active').hidden, false);
  const pause = $('pause').onclick();
  const stop = audio.shift();
  assert.equal(stop.type, 'audio_stop');
  session.paused = true;
  client.publish();
  port.onMessage.emit({ type: 'audio_result', id: stop.id });
  requests.shift().resolve({});
  await pause;
  assert.equal($('audio-active').hidden, true);
  const resume = $('pause').onclick();
  session.paused = false;
  client.publish();
  requests.shift().resolve({});
  await resume;
  assert.deepEqual(audio, []);
  client.command('audio_route');
  assert.deepEqual(commands, []);
  assert.deepEqual(audio, []);
});

test('audio stop invalidates late route replies and restoration failure is not retried automatically while paused', async t => {
  const { $, client, session, requests, audio, port } = await host(t);
  $('audio-enable').onclick();
  const list = audio.shift();
  port.onMessage.emit({ type: 'audio_result', id: list.id, outputs: [{ id: '', label: '' }] });
  $('audio-output').value = '';
  $('audio-apply').onclick();
  const route = audio.shift();
  const pause = $('pause').onclick();
  const stop = audio.shift();
  assert.equal(stop.type, 'audio_stop');
  port.onMessage.emit({ type: 'audio_result', id: route.id, count: 1 });
  assert.equal($('audio-stop').disabled, true);
  session.paused = true;
  client.publish();
  port.onMessage.emit({ type: 'audio_result', id: stop.id, code: 'audio_restore_failed' });
  requests.shift().resolve({});
  await pause;
  assert.equal($('audio-active').hidden, false);
  assert.equal($('audio-stop').disabled, false);
  assert.deepEqual(audio, []);
  $('audio-stop').onclick();
  const retry = audio.shift();
  assert.equal(retry.type, 'audio_stop');
  port.onMessage.emit({ type: 'audio_result', id: retry.id });
  assert.equal($('audio-active').hidden, true);
});

test('OBS is opt-in, cue is host-only, and pause invalidates the source without replay', async t => {
  const { $, client, session, requests, clipboard, commands } = await host(t, {}, {}, true);
  assert.equal($('overlay-active').hidden, true);
  await $('overlay-cue').onclick();
  assert.deepEqual(requests, []);
  const enable = $('overlay-enable').onclick();
  assert.equal(requests[0].type, 'overlay_create');
  session.overlayEnabled = true;
  client.publish();
  requests.shift().resolve({ token: 'a'.repeat(64), expiresAt: Date.now() + 300000 });
  await enable;
  assert.equal($('overlay-cue').disabled, true);
  await $('overlay-copy').onclick();
  assert.equal(clipboard[0], 'http://127.0.0.1:4051/v2/overlay#' + 'a'.repeat(64));
  session.overlayConnected = true;
  client.publish();
  assert.equal($('overlay-copy').hidden, true);
  assert.equal($('overlay-cue').disabled, false);
  const cue = $('overlay-cue').onclick();
  assert.equal(requests[0].type, 'overlay_cue');
  requests.shift().resolve({});
  await cue;
  client.command('overlay_cue');
  assert.deepEqual(commands, []);
  const pause = $('pause').onclick();
  assert.equal(requests[0].type, 'overlay_stop');
  assert.equal(requests[1].type, 'pause');
  session.overlayEnabled = session.overlayConnected = false;
  session.paused = true;
  client.publish();
  requests.shift().resolve({});
  requests.shift().resolve({});
  await pause;
  await tick();
  assert.equal($('overlay-active').hidden, true);
  const resume = $('pause').onclick();
  session.paused = false;
  client.publish();
  requests.shift().resolve({});
  await resume;
  assert.deepEqual(requests, []);
  assert.equal($('overlay-active').hidden, true);
});

test('reconnecting host cannot forward a late guest command despite retained grants', async t => {
  const { client, guest, requests, commands, checkbox } = await host(t);
  checkbox.checked = true;
  checkbox.onchange();
  guest.capabilities = ['next'];
  client.publish();
  requests.shift().resolve({});
  await tick();
  client.publish('reconnecting');
  client.command('next');
  assert.deepEqual(commands, []);
  client.publish();
  client.command('next');
  assert.deepEqual(commands, ['next']);
});


test('default remote relay does not expose the local OBS controls', async t => {
  const { $, requests } = await host(t);
  assert.equal($('overlay-settings').hidden, true);
  assert.equal($('overlay-active').hidden, true);
  await $('overlay-enable').onclick();
  assert.deepEqual(requests, []);
});

test('country requests carry the selected code only after acknowledgement and cancel on revocation', async t => {
  const { client, guest, requests, row, countryMessages } = await host(t);
  const checkbox = row.children[2].children[5].children[0];
  client.country('FR');
  assert.deepEqual(countryMessages, []);
  checkbox.checked = true;
  checkbox.onchange();
  assert.equal(requests[0].payload.capabilities.join(','), 'country');
  guest.capabilities = ['country'];
  client.publish();
  client.country('FR');
  assert.deepEqual(countryMessages, []);
  requests.shift().resolve({});
  await tick();
  client.country('FR');
  assert.deepEqual(countryMessages, [{ type: 'command', action: 'country', country: 'FR' }]);
  checkbox.checked = false;
  checkbox.onchange();
  assert.deepEqual(countryMessages[1], { type: 'country_cancel' });
  guest.capabilities = [];
  client.publish();
  requests.shift().resolve({});
  await tick();
});
