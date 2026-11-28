importScripts('session-update.js');

const U = SessionUpdate;
const installed = chrome.runtime.getManifest().version;
const EXPIRY = 'extension-update-expiry';
let pending = Promise.resolve();

function serialize(operation) {
  const result = pending.then(operation);
  pending = result.catch(error => console.warn('Extension update state unavailable:', error.message));
  return result;
}
async function state(check = false) {
  const data = await chrome.storage.local.get([U.CACHE, U.LATER]);
  let cache = data[U.CACHE];
  if (check) {
    const next = await U.refresh(cache, installed, Date.now());
    if (next !== cache) await chrome.storage.local.set({ [U.CACHE]: next });
    cache = next;
  }
  const now = Date.now();
  const current = U.cachedUpdate(cache, installed, now);
  const update = U.visibleUpdate(cache, data[U.LATER], installed, now);
  await chrome.action.setBadgeText({ text: update ? '↑' : '' });
  if (update) await chrome.action.setBadgeBackgroundColor({ color: '#22547a' });
  await chrome.alarms.clear(EXPIRY);
  if (current) await chrome.alarms.create(EXPIRY, { when: current.expiresAt });
  return update;
}
function trusted(sender) {
  if (sender.id !== chrome.runtime.id || typeof sender.url !== 'string') return false;
  try {
    const url = new URL(sender.url);
    return url.protocol === 'chrome-extension:' && url.hostname === chrome.runtime.id && !url.username && !url.password &&
      ['/launcher.html', '/session-host.html'].includes(url.pathname);
  } catch { return false; }
}
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (!trusted(sender) || !['extension-update-check', 'extension-update-later'].includes(message?.type)) return false;
  serialize(async () => {
    if (message.type === 'extension-update-later') {
      const data = await chrome.storage.local.get(U.CACHE);
      const current = U.cachedUpdate(data[U.CACHE], installed, Date.now());
      if (current?.version === message.version) {
        await chrome.storage.local.set({ [U.LATER]: { version: current.version, until: Date.now() + U.POSTPONE } });
      }
      return state();
    }
    return state(true);
  }).then(update => respond({ update }), () => respond({ update: null }));
  return true;
});
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === EXPIRY) serialize(() => state());
});
chrome.runtime.onStartup.addListener(() => serialize(() => state()));
chrome.runtime.onInstalled.addListener(() => serialize(() => state()));
