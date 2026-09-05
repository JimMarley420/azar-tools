// Route la lecture TTS vers la page « Lecteur TTS » de l'extension (audio.html).
// Le player garde un port ouvert (chrome.runtime.connect) : tant qu'il est
// ouvert, le service worker reste vivant. Intelligence : si la page n'est pas
// ouverte/connectée, on l'ouvre pour que le live fasse l'activation unique.

let playerPort = null;

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'tts-player') return;
  playerPort = port;
  port.onDisconnect.addListener(() => {
    if (playerPort === port) playerPort = null;
  });
});

function findPlayerTab(url) {
  return chrome.tabs.query({ url })
    .then((tabs) => (tabs && tabs.length ? tabs[0] : null))
    .catch(() => chrome.tabs.query({}).then((all) => (all.find((t) => t.url && t.url.startsWith(url))) || null));
}

async function ensurePlayerOpen() {
  if (playerPort) return false;
  const url = chrome.runtime.getURL('audio.html');
  const tab = await findPlayerTab(url);
  if (tab) return false;
  await chrome.tabs.create({ url, active: true });
  return true;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string') return false;

  if (msg.type === 'ensurePlayer') {
    ensurePlayerOpen().then((created) => sendResponse({ ok: true, created }), () => sendResponse({ ok: false }));
    return true;
  }

  if (msg.type === 'closePlayer') {
    const url = chrome.runtime.getURL('audio.html');
    findPlayerTab(url)
      .then((tab) => { if (tab && tab.id) chrome.tabs.remove(tab.id).catch(() => {}); })
      .catch(() => {});
    playerPort = null;
    sendResponse({ ok: true });
    return true;
  }

  if (msg.type === 'playTts') {
    (async () => {
      // Si le live a désactivé le module TTS, on n'ouvre pas la page lecteur
      // et on ne lance aucun système audio (le serveur doit de toute façon
      // déjà bloquer ces messages).
      const stored = await chrome.storage.local.get('modules');
      if (stored.modules && stored.modules.tts === false) return { ok: false, error: 'module tts désactivé' };

      const text = String(msg.text || '').trim().slice(0, 300);
      if (!text) return { ok: false, error: 'texte vide' };
      const lang = /^[a-z]{2}(-[A-Z]{2})?$/.test(String(msg.lang || '')) ? msg.lang : 'fr';

      const created = await ensurePlayerOpen();
      // La page vient d'être créée ? elle va envoyer son port dans un instant.
      for (let i = 0; i < 30 && !playerPort; i++) {
        await new Promise((r) => setTimeout(r, 150));
      }
      if (!playerPort) return { ok: false, error: created ? 'page lecteur ouverte, en attente d\'activation' : 'page lecteur non connectée' };

      const url = 'https://azar.multichat.cloud/tts?text=' + encodeURIComponent(text) + '&lang=' + encodeURIComponent(lang);
      const res = await fetch(url);
      if (!res.ok) return { ok: false, error: 'tts http ' + res.status };
      const buffer = await res.arrayBuffer();

      // On passe le MP3 en base64 : contrairement aux ArrayBuffer (que la
      // sérialisation d'Opera dégrade en objet opaque), une chaîne survit
      // toujours au postMessage par port.
      playerPort.postMessage({ type: 'tts-audio', text, lang, b64: bytesToBase64(new Uint8Array(buffer)) });
      return { ok: true };
    })().then(sendResponse, (err) => sendResponse({ ok: false, error: String(err && err.message || err) }));
    return true;
  }

  return false;
});

function bytesToBase64(bytes) {
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}