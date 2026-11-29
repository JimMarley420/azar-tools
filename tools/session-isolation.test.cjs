const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createHash, createPublicKey } = require('node:crypto');
const { packageExtension } = require('./package-extension.cjs');
const root = path.join(__dirname, '..', 'extension');
test('retired extension entry points are removed from the source tree', () => {
  for (const file of ["audio.html","audio.js","content.js","manifest.legacy.json","popup.html","popup.js","service-worker.js","webrtc-ip.js"]) {
    assert.equal(fs.existsSync(path.join(root, file)), false, `Retired extension file: ${file}`);
  }
});
test('v2 package excludes all legacy scripts, privileges and entry points', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azar-extension-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const output = path.join(dir, 'v2');
  packageExtension(output);
  const manifest = JSON.parse(fs.readFileSync(path.join(output, 'manifest.json'), 'utf8'));
  const publicKey = Buffer.from(manifest.key, 'base64');
  assert.equal(publicKey.toString('base64'), manifest.key);
  const parsed = createPublicKey({ key: publicKey, format: 'der', type: 'spki' });
  assert.equal(parsed.asymmetricKeyType, 'rsa');
  const id = createHash('sha256').update(publicKey).digest('hex').slice(0, 32)
    .replace(/[0-9a-f]/g, digit => String.fromCharCode(97 + parseInt(digit, 16)));
  assert.equal(id, 'bkohdheeooefhmnfchndkfojinokmhjc', 'Distributed Chromium identity changed');
  assert.deepEqual(manifest.permissions, ['storage', 'clipboardWrite', 'alarms']);
  assert.deepEqual(manifest.host_permissions, ['https://*.azarlive.com/*', 'https://azarlive.com/*', 'https://api.github.com/*']);
  assert.deepEqual(manifest.optional_permissions, ['identity']);
  assert.deepEqual(manifest.optional_host_permissions, ['https://accounts.spotify.com/*', 'https://api.spotify.com/*']);
  assert.deepEqual(manifest.background, { service_worker: 'session-update-worker.js' });
  assert.equal(manifest.action.default_popup, 'launcher.html');
  assert.deepEqual(manifest.content_scripts.flatMap(script => script.js), ['session-audio.js', 'session-content.js']);
  assert.ok(manifest.content_scripts.every(script => script.world !== 'MAIN' && !script.all_frames));
  assert.deepEqual(fs.readdirSync(output).sort(), [
    'LICENSE.txt', 'PROJECT-NOTICE.txt', 'icons', 'launcher.html', 'launcher.js', 'manifest.json', 'session-audio.js',
    'session-client.js', 'session-content.js', 'session-host.html', 'session-host.js',
    'session-language.js', 'session-spotify.js', 'session-theme.css', 'session-update-banner.js',
    'session-update-worker.js', 'session-update.js',
  ]);
  for (const notice of ['LICENSE.txt', 'PROJECT-NOTICE.txt']) {
    assert.deepEqual(fs.readFileSync(path.join(output, notice)), fs.readFileSync(path.join(__dirname, '..', notice)));
  }
  assert.throws(() => packageExtension(output), /EEXIST/);
  for (const file of fs.readdirSync(output).filter(name => /\.(js|html)$/.test(name))) {
    const data = fs.readFileSync(path.join(output, file), 'utf8');
    assert.doesNotMatch(data, /webrtc-ip\.js|ip\.multichat\.cloud|azar\.multichat\.cloud\/tts|href="popup\.html"|remote-ip/);
  }
});
function event() {
  const handlers = [];
  return { addListener: fn => handlers.push(fn), emit: value => Promise.all(handlers.map(fn => fn(value))) };
}
test('isolated content script accepts only the selected host port and explicit actions', async () => {
  const connect = event();
  let time = 0, clicks = 0;
  const button = { innerText: 'Next Video Chat', disabled: false,
    getBoundingClientRect: () => ({ width: 100, height: 20 }), getAttribute: () => null,
    querySelector: () => null, click: () => { clicks++; } };
  const context = vm.createContext({
    chrome: { runtime: { id: 'test', getURL: name => 'chrome-extension://test/' + name, onConnect: connect } },
    navigator: { mediaDevices: {} }, performance: { now: () => time }, console,
    document: {
      querySelectorAll: selector => selector.startsWith('button') ? [button] : [],
      querySelector: () => null,
    },
  });
  for (const file of ['session-audio.js', 'session-content.js'])
    vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context);
  function port(id = 'test', page = 'session-host.html?tab=7') {
    const inbox = [];
    return { name: 'azar-v2-host', sender: { id, url: 'chrome-extension://test/' + page }, inbox,
      onMessage: event(), onDisconnect: event(), postMessage: msg => inbox.push(JSON.parse(JSON.stringify(msg))) };
  }
  for (const invalid of [port('other'), port('test', 'launcher.html')]) {
    await connect.emit(invalid);
    await invalid.onMessage.emit({ type: 'command', action: 'next' });
    assert.equal(invalid.inbox.length, 0);
  }
  const host = port();
  await connect.emit(host);
  assert.deepEqual(host.inbox.shift(), { type: 'ready' });
  const extra = port();
  await connect.emit(extra);
  assert.equal(extra.inbox[0].type, 'rejected');
  for (const action of ['chat', 'geo', 'spotify_request', 'constructor', 'audio_route', 'overlay_cue'])
    await host.onMessage.emit({ type: 'command', action });
  assert.equal(clicks, 0);
  await host.onMessage.emit({ type: 'command', action: 'next' });
  assert.deepEqual(host.inbox.shift(), { type: 'action', action: 'next', accepted: true });
  await host.onMessage.emit({ type: 'command', action: 'next' });
  assert.equal(host.inbox.shift().accepted, false);
  time += 1500;
  button.disabled = true;
  await host.onMessage.emit({ type: 'command', action: 'next' });
  assert.equal(host.inbox.shift().accepted, false);
  button.disabled = false;
  await host.onMessage.emit({ type: 'command', action: 'start' });
  assert.equal(host.inbox.shift().accepted, false);
  await host.onDisconnect.emit();
  await host.onMessage.emit({ type: 'command', action: 'next' });
  assert.equal(clicks, 1);
});


test('packaged host and Windows session form default to the same TLS relay', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azar-endpoint-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const output = path.join(dir, 'v2');
  packageExtension(output);
  const html = fs.readFileSync(path.join(output, 'session-host.html'), 'utf8');
  const xaml = fs.readFileSync(path.join(__dirname, '../azarSkip.UI/azarSkip.UI/GuestSessionWindow.xaml'), 'utf8');
  const expected = 'wss://relay-azar.jimmy-marley.space/v2';
  assert.equal(html.match(/<input\b[^>]*\bid="endpoint"[^>]*\bvalue="([^"]+)"/)?.[1], expected);
  assert.equal(xaml.match(/<TextBox\b[^>]*\bx:Name="EndpointBox"[^>]*\bText="([^"]+)"/)?.[1], expected);
});

test('country selection uses the native modal, refuses active chat and unknown codes', async () => {
  const connect = event();
  let active = false, opened = false, saved = 0, clicks = 0;
  const node = props => ({ disabled: false, getBoundingClientRect: () => ({ width: 100, height: 20 }), getAttribute: () => null, ...props });
  const radio = { value: 'FR', checked: false, click() { this.checked = true; } };
  const label = node({ querySelector: () => radio });
  const save = node({ click() { saved++; opened = false; } });
  const modal = { querySelectorAll: () => [label], querySelector: () => save };
  const locationButton = node({ click() { clicks++; opened = true; } });
  const next = node({ innerText: 'Next Video Chat', querySelector: () => null });
  const context = vm.createContext({
    chrome: { runtime: { id: 'test', getURL: name => 'chrome-extension://test/' + name, onConnect: connect } },
    navigator: { mediaDevices: {} }, performance: { now: () => 0 }, console, setTimeout,
    document: {
      querySelectorAll: selector => selector.startsWith('button') && active ? [next] : [],
      querySelector: selector => selector.includes('icLocation') ? { closest: () => locationButton } :
        selector.includes('LocationPreferenceModal') && opened ? modal : null,
    },
  });
  for (const file of ['session-audio.js', 'session-content.js'])
    vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context);
  const inbox = [];
  const port = { name: 'azar-v2-host', sender: { id: 'test', url: 'chrome-extension://test/session-host.html?tab=7' },
    onMessage: event(), onDisconnect: event(), postMessage: msg => inbox.push(JSON.parse(JSON.stringify(msg))) };
  await connect.emit(port);
  inbox.shift();
  const command = country => port.onMessage.emit({ type: 'command', action: 'country', country });
  await command('ZZ');
  assert.equal(inbox.shift().accepted, false);
  active = true;
  await command('FR');
  assert.equal(inbox.shift().accepted, false);
  assert.equal(clicks, 0);
  active = false;
  await command('FR');
  assert.equal(inbox.shift().accepted, true);
  assert.equal(clicks, 1);
  assert.equal(saved, 1);
  assert.equal(radio.checked, true);
  radio.checked = false;
  const pending = command('FR');
  await port.onMessage.emit({ type: 'country_cancel' });
  await pending;
  assert.equal(inbox.shift().accepted, false);
  assert.equal(saved, 1);
  assert.equal(radio.checked, false);
});
