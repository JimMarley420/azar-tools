const SessionUpdate = (() => {
  'use strict';
  const REPO = 'JimMarley420/azar-tools';
  const API = 'https://api.github.com/repos/' + REPO + '/releases';
  const RELEASES = 'https://github.com/' + REPO + '/releases';
  const HOUR = 3600000, FRESH = HOUR, MAX_AGE = 6 * HOUR, POSTPONE = 24 * HOUR;
  const CACHE = 'extensionUpdateCache', LATER = 'extensionUpdateLater';
  function version(value) {
    if (typeof value !== 'string' || !/^(0|[1-9]\d{0,4})(\.(0|[1-9]\d{0,4})){2}$/.test(value)) return null;
    const parts = value.split('.').map(Number);
    return parts.join('.') !== value || parts.some(n => n > 65535) || parts.every(n => n === 0) ? null : parts;
  }
  function compare(a, b) {
    const x = version(a), y = version(b);
    if (!x || !y) throw new Error('Invalid extension version');
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
  }
  function links(value) {
    if (!version(value)) throw new Error('Invalid extension version');
    const tag = 'extension-v' + value, name = 'AzarRemote-Extension-' + value + '.zip';
    const download = RELEASES + '/download/' + tag + '/' + name;
    return { name, download, checksum: download + '.sha256', notes: RELEASES + '/tag/' + tag };
  }
  function select(releases, installed) {
    if (!version(installed) || !Array.isArray(releases)) throw new Error('Invalid update input');
    const seen = new Set();
    let newest = null;
    for (const release of releases) {
      if (!release || typeof release.tag_name !== 'string') throw new Error('Invalid release');
      if (!release.tag_name.startsWith('extension-v')) continue;
      if (typeof release.draft !== 'boolean' || typeof release.prerelease !== 'boolean') throw new Error('Invalid release status');
      if (release.draft || release.prerelease) continue;
      const value = release.tag_name.slice('extension-v'.length);
      if (!version(value) || seen.has(value)) throw new Error('Invalid or duplicate extension release');
      seen.add(value);
      if (!newest || compare(value, newest.value) > 0) newest = { value, release };
    }
    if (!newest || compare(newest.value, installed) <= 0) return null;
    const { value, release } = newest;
    const expected = links(value);
    if (!Array.isArray(release.assets) || release.assets.length !== 2) throw new Error('Invalid extension assets');
    function asset(name, url, limit) {
      const matches = release.assets.filter(item => item?.name === name);
      const item = matches[0];
      if (matches.length !== 1 || item.state !== 'uploaded' || item.browser_download_url !== url ||
          !Number.isSafeInteger(item.size) || item.size < 1 || item.size > limit ||
          typeof item.digest !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(item.digest) || item.digest.length !== 71) {
        throw new Error('Invalid extension asset');
      }
      return item.digest;
    }
    const digest = asset(expected.name, expected.download, 16 * 1024 * 1024);
    asset(expected.name + '.sha256', expected.checksum, 1024);
    return { version: value, digest };
  }
  async function boundedJson(response) {
    const reader = response.body?.getReader();
    if (!reader) throw new Error('Missing release response');
    const chunks = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 2 * 1024 * 1024) throw new Error('Release response too large');
        chunks.push(value);
      }
    } finally {
      if (size > 2 * 1024 * 1024) await reader.cancel();
      reader.releaseLock();
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  }
  function retryTime(headers, now) {
    const retry = headers.get('retry-after');
    let next = 0;
    if (retry && /^\d+$/.test(retry)) next = now + Number(retry) * 1000;
    else if (retry) next = Date.parse(retry);
    const reset = headers.get('x-ratelimit-reset');
    if (reset && /^\d+$/.test(reset) && headers.get('x-ratelimit-remaining') === '0') {
      next = Math.max(Number.isFinite(next) ? next : 0, Number(reset) * 1000);
    }
    return Number.isSafeInteger(next) && next > now ? next : 0;
  }
  class LookupError extends Error {
    constructor(message, { invalidate = false, retryAt = 0 } = {}) {
      super(message); this.invalidate = invalidate; this.retryAt = retryAt;
    }
  }
  async function lookup(installed, fetcher = fetch) {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 15000);
    try {
      const releases = [];
      for (let page = 1; page <= 10; page++) {
        const response = await fetcher(API + '?per_page=100&page=' + page, {
          method: 'GET', credentials: 'omit', redirect: 'error', cache: 'no-store', signal: abort.signal,
          headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
        });
        if (!response.ok) {
          const retryAt = retryTime(response.headers, Date.now());
          const rate = response.status === 429 || (response.status === 403 && retryAt > 0);
          throw new LookupError('GitHub release lookup: HTTP ' + response.status, {
            retryAt, invalidate: !rate && [401, 403, 404].includes(response.status),
          });
        }
        let entries;
        try { entries = await boundedJson(response); }
        catch (error) {
          if (abort.signal.aborted) throw error;
          throw new LookupError('Invalid release metadata', { invalidate: true });
        }
        if (!Array.isArray(entries) || entries.length > 100) throw new LookupError('Invalid release page', { invalidate: true });
        releases.push(...entries);
        if (entries.length < 100) {
          try { return select(releases, installed); }
          catch { throw new LookupError('Invalid extension release metadata', { invalidate: true }); }
        }
      }
      throw new LookupError('Release list limit exceeded', { invalidate: true });
    } finally { clearTimeout(timer); }
  }
  function cachedUpdate(cache, installed, now) {
    if (!cache || cache.installed !== installed || !Number.isSafeInteger(cache.checkedAt) ||
        cache.checkedAt > now || now - cache.checkedAt >= MAX_AGE || !cache.update ||
        !version(cache.update.version) || compare(cache.update.version, installed) <= 0 ||
        typeof cache.update.digest !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(cache.update.digest) ||
        cache.update.digest.length !== 71) return null;
    return { version: cache.update.version, expiresAt: cache.checkedAt + MAX_AGE, digest: cache.update.digest };
  }
  function visibleUpdate(cache, later, installed, now) {
    const update = cachedUpdate(cache, installed, now);
    if (!update) return null;
    if (later?.version === update.version && Number.isSafeInteger(later.until) &&
        later.until > now && later.until <= now + POSTPONE) return null;
    return update;
  }
  async function refresh(cache, installed, now, load = lookup, random = Math.random) {
    if (cache?.installed === installed && Number.isSafeInteger(cache.attemptedAt) &&
        cache.attemptedAt <= now && Number.isSafeInteger(cache.nextAttempt) && cache.nextAttempt > now) return cache;
    try {
      const update = await load(installed);
      return { installed, update, checkedAt: now, attemptedAt: now, nextAttempt: now + FRESH, failures: 0 };
    } catch (error) {
      console.warn('Extension update check unavailable:', error.message);
      const failures = Math.min(5, (cache?.installed === installed && Number.isInteger(cache.failures) ?
        Math.max(0, cache.failures) : 0) + 1);
      const delay = Math.min(6 * HOUR, 15 * 60000 * (2 ** (failures - 1)));
      const previous = !error.invalidate && cachedUpdate(cache, installed, now);
      return { installed, update: previous ? { version: previous.version, digest: previous.digest } : null,
        checkedAt: previous ? cache.checkedAt : 0, attemptedAt: now,
        nextAttempt: Math.max(now + Math.floor(delay / 2 + random() * delay / 2), error.retryAt || 0,
          error.invalidate ? now + HOUR : 0), failures };
    }
  }
  return { version, compare, links, select, lookup, refresh, cachedUpdate, visibleUpdate, HOUR, FRESH, MAX_AGE, POSTPONE, CACHE, LATER };
})();
if (typeof module !== 'undefined') module.exports = SessionUpdate;
