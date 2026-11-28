(() => {
  'use strict';
  const U = SessionUpdate;
  const banner = document.getElementById('update-banner');
  const installed = chrome.runtime.getManifest().version;
  const $ = id => document.getElementById(id);
  let current = null, expiry = null, poll = null, refreshing = false, closed = false;
  function render(update) {
    if (closed) return;
    clearTimeout(expiry);
    current = null;
    banner.hidden = true;
    for (const id of ['update-download', 'update-notes', 'update-checksum']) $(id).removeAttribute('href');
    if (!update || !U.version(update.version) || U.compare(update.version, installed) <= 0 ||
        !Number.isSafeInteger(update.expiresAt) || update.expiresAt <= Date.now() ||
        update.expiresAt > Date.now() + U.MAX_AGE) return;
    current = update;
    const urls = U.links(update.version);
    $('update-version').textContent = installed + ' → ' + update.version;
    $('update-download').href = urls.download;
    $('update-notes').href = urls.notes;
    $('update-checksum').href = urls.checksum;
    banner.hidden = false;
    expiry = setTimeout(() => render(null), update.expiresAt - Date.now());
  }
  async function check() {
    if (closed || refreshing) return;
    refreshing = true;
    try {
      const response = await chrome.runtime.sendMessage({ type: 'extension-update-check' });
      render(response?.update);
    } catch (error) {
      console.warn('Extension update notification unavailable:', error.message);
      render(null);
    } finally { refreshing = false; }
  }
  $('update-later').addEventListener('click', async () => {
    if (!current) return;
    const value = current.version;
    $('update-later').disabled = true;
    try {
      const response = await chrome.runtime.sendMessage({ type: 'extension-update-later', version: value });
      render(response?.update);
    } catch (error) {
      console.warn('Could not postpone extension update:', error.message);
    } finally { $('update-later').disabled = false; }
  });
  $('update-download').addEventListener('click', event => {
    if (!current || current.expiresAt <= Date.now()) { event.preventDefault(); render(null); }
  });
  function changed(changes, area) {
    if (area === 'local' && (Object.hasOwn(changes, U.CACHE) || Object.hasOwn(changes, U.LATER))) check();
  }
  chrome.storage.onChanged.addListener(changed);
  if (document.body.classList.contains('host')) {
    poll = setInterval(() => { if (!document.hidden) check(); }, U.FRESH / 2);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
  }
  window.addEventListener('pagehide', () => {
    closed = true;
    clearTimeout(expiry); clearInterval(poll);
    chrome.storage.onChanged.removeListener(changed);
  }, { once: true });
  check();
})();
