const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const U = require('../extension/session-update.js');
const digest = 'sha256:' + 'a'.repeat(64);
const now = 1700000000000;
function release(version, extra = {}) {
  const urls = U.links(version);
  return {
    tag_name: 'extension-v' + version, draft: false, prerelease: false,
    assets: [
      { name: urls.name, browser_download_url: urls.download, size: 10000, digest, state: 'uploaded' },
      { name: urls.name + '.sha256', browser_download_url: urls.checksum, size: 100, digest, state: 'uploaded' },
    ], ...extra,
  };
}
test('numeric ordering, stable channel and independent Windows tags', () => {
  const entries = [release('1.9.9'), release('1.10.0'), release('1.11.0', { prerelease: true }),
    release('1.12.0', { draft: true }), { tag_name: 'v99.0.0', draft: false, prerelease: false }];
  assert.deepEqual(U.select(entries, '1.9.0'), { version: '1.10.0', digest });
  assert.equal(U.select(entries, '1.10.0'), null);
  assert.equal(U.select(entries, '2.0.0'), null);
  for (const value of ['01.2.3', '1.2.65536', '0.0.0', '1.2', '1.2.3\n']) assert.equal(U.version(value), null);
});
test('malformed or duplicate newest stable release never falls back to older packages', () => {
  const valid = release('1.17.0');
  for (const assets of [
    [],
    [valid.assets[0], valid.assets[0]],
    [{ ...valid.assets[0], browser_download_url: 'https://example.com/update.zip' }, valid.assets[1]],
    [{ ...valid.assets[0], digest: null }, valid.assets[1]],
    [{ ...valid.assets[0], state: 'starter' }, valid.assets[1]],
    [{ ...valid.assets[0], size: 20 * 1024 * 1024 }, valid.assets[1]],
  ]) assert.throws(() => U.select([release('1.16.1'), { ...valid, assets }], '1.16.0'), /Invalid extension asset/);
  assert.throws(() => U.select([valid, valid], '1.16.0'), /duplicate/);
  assert.throws(() => U.select([{ ...valid, tag_name: 'extension-v01.17.0' }], '1.16.0'), /Invalid/);
});
test('lookup reads fixed HTTPS API pages without credentials or redirects', async () => {
  const calls = [];
  const result = await U.lookup('1.16.0', async (url, options) => {
    calls.push({ url, options });
    return Response.json(calls.length === 1 ? Array.from({ length: 100 }, (_, i) => ({ tag_name: 'v2.0.' + i })) : [release('1.17.0')]);
  });
  assert.deepEqual(result, { version: '1.17.0', digest });
  assert.equal(calls.length, 2);
  for (const [i, call] of calls.entries()) {
    assert.equal(call.url, 'https://api.github.com/repos/JimMarley420/azar-tools/releases?per_page=100&page=' + (i + 1));
    assert.equal(call.options.credentials, 'omit');
    assert.equal(call.options.redirect, 'error');
    assert.equal(call.options.headers.Authorization, undefined);
  }
});
test('cache coalesces opens, expires and postpones only the selected version', async () => {
  let calls = 0;
  const load = async () => { calls++; return { version: '1.17.0', digest }; };
  const cache = await U.refresh(null, '1.16.0', now, load);
  assert.equal(await U.refresh(cache, '1.16.0', now + 1, load), cache);
  assert.equal(calls, 1);
  assert.equal(U.visibleUpdate(cache, null, '1.16.0', now).version, '1.17.0');
  assert.equal(U.visibleUpdate(cache, { version: '1.17.0', until: now + U.POSTPONE }, '1.16.0', now), null);
  assert.equal(U.visibleUpdate(cache, { version: '1.16.1', until: now + U.POSTPONE }, '1.16.0', now).version, '1.17.0');
  assert.equal(U.visibleUpdate(cache, null, '1.17.0', now), null);
  assert.equal(U.visibleUpdate(cache, null, '1.16.0', now + U.MAX_AGE), null);
});
test('offline failures retain only fresh known results; private repository errors clear them', async () => {
  const installed = '1.16.0';
  const cache = await U.refresh(null, installed, now, async () => ({ version: '1.17.0', digest }));
  const offline = await U.refresh(cache, installed, now + U.FRESH, async () => { throw new Error('offline'); }, () => 0);
  assert.equal(offline.update.version, '1.17.0');
  assert.equal(offline.checkedAt, now);
  assert.ok(offline.nextAttempt > now + U.FRESH);
  const denied = await U.refresh(cache, installed, now + U.FRESH,
    () => U.lookup(installed, async () => new Response(null, { status: 404 })));
  assert.equal(denied.update, null);
  const expired = await U.refresh(cache, installed, now + U.MAX_AGE,
    async () => { throw new Error('offline'); });
  assert.equal(expired.update, null);
});
test('rate limit respects Retry-After and does not retry immediately', async () => {
  const start = Date.now();
  let calls = 0;
  const result = await U.refresh(null, '1.16.0', start, () => U.lookup('1.16.0', async () => {
    calls++; return new Response(null, { status: 429, headers: { 'Retry-After': '3600' } });
  }));
  assert.equal(result.update, null);
  assert.ok(result.nextAttempt >= start + U.HOUR);
  await U.refresh(result, '1.16.0', start + 1000, async () => { calls++; });
  assert.equal(calls, 1);
});
test('worker accepts only its two UI pages and coalesces simultaneous checks', async () => {
  const store = {}, calls = [], badge = [];
  const event = () => ({ addListener(fn) { this.fn = fn; } });
  const runtime = { id: 'test', getManifest: () => ({ version: '1.16.0' }), onMessage: event(), onStartup: event(), onInstalled: event() };
  const sandbox = vm.createContext({
    URL, Date, console, SessionUpdate: { ...U, refresh: (cache, installed, time) => U.refresh(cache, installed, time, async () => {
      calls.push(installed); return { version: '1.17.0', digest };
    }) },
    importScripts() {}, chrome: {
      runtime, storage: { local: { async get() { return { ...store }; }, async set(values) { Object.assign(store, values); } } },
      action: { async setBadgeText(value) { badge.push(value.text); }, async setBadgeBackgroundColor() {} },
      alarms: { async clear() {}, async create() {}, onAlarm: event() },
    },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../extension/session-update-worker.js'), 'utf8'), sandbox);
  const send = (type, url, version) => new Promise(resolve => {
    const keep = runtime.onMessage.fn({ type, version }, { id: 'test', url }, resolve);
    if (!keep) resolve(null);
  });
  assert.equal(await send('extension-update-check', 'https://azarlive.com/'), null);
  assert.equal(await send('extension-update-check', 'chrome-extension://other/launcher.html'), null);
  const [popup, host] = await Promise.all([send('extension-update-check', 'chrome-extension://test/launcher.html'),
    send('extension-update-check', 'chrome-extension://test/session-host.html?tab=7')]);
  assert.equal(popup.update.version, '1.17.0');
  assert.equal(host.update.version, '1.17.0');
  assert.equal(calls.length, 1);
  assert.equal(badge.at(-1), '↑');
  assert.equal((await send('extension-update-later', 'chrome-extension://test/launcher.html', '1.17.0')).update, null);
  assert.equal(badge.at(-1), '');
  assert.equal((await send('extension-update-check', 'chrome-extension://test/session-host.html')).update, null);
});
test('banner uses exact asset URLs, postpones and never downloads automatically', async () => {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, { hidden: true, disabled: false, href: undefined,
      removeAttribute(name) { delete this[name]; }, addEventListener(name, fn) { this[name] = fn; } });
    return elements.get(id);
  };
  const sent = [];
  const value = { version: '1.17.0', digest, expiresAt: Date.now() + U.HOUR };
  const sandbox = vm.createContext({
    SessionUpdate: U, Date, console,
    setTimeout: () => 1, clearTimeout() {}, setInterval: () => 2, clearInterval() {},
    window: { addEventListener() {} },
    document: { getElementById: element, body: { classList: { contains: () => false } } },
    chrome: { runtime: { getManifest: () => ({ version: '1.16.0' }), async sendMessage(msg) {
      sent.push(msg.type); return { update: msg.type === 'extension-update-check' ? value : null };
    } }, storage: { onChanged: { addListener() {}, removeListener() {} } } },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../extension/session-update-banner.js'), 'utf8'), sandbox);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(element('update-banner').hidden, false);
  assert.equal(element('update-version').textContent, '1.16.0 → 1.17.0');
  assert.equal(element('update-download').href, 'https://github.com/JimMarley420/azar-tools/releases/download/extension-v1.17.0/AzarRemote-Extension-1.17.0.zip');
  assert.deepEqual(sent, ['extension-update-check']);
  await element('update-later').click();
  assert.equal(element('update-banner').hidden, true);
  assert.equal(element('update-download').href, undefined);
});
