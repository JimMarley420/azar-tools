(() => {
  const SERVER = 'wss://azar.multichat.cloud';
  let socket = null;
  let room = null;
  let reconnectTimer = null;
  let reconnectDelay = 1000;
  let manualClose = false;
  let lastAction = null;
  let lastActionTime = 0;
  let shouldConnect = false;
  let liveState = 'offline'; // offline | connecting | connected | error

  function setLive(s) {
    liveState = s;
    try { chrome.storage.local.set({ liveState: s }); } catch {}
  }

  // Réagir aux changements de config du popup (room / connecté / modules)
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.connected) {
      const on = !!changes.connected.newValue;
      if (on) { readAndConnect(); }
      else { manualClose = true; try { socket?.close(); } catch {} socket = null; setLive('offline'); }
    } else if (changes.room || changes.sitePass) {
      if (shouldConnect) { readAndConnect(); }
    } else if (changes.modules) {
      if (shouldConnect) sendModules();
    } else if (changes.geoKey) {
      // La clé API a changé : on re-géolocalise la dernière IP connue.
      if (shouldConnect) {
        chrome.storage.local.get('remoteIp', ({ remoteIp }) => {
          if (remoteIp && typeof remoteIp === 'string') geoLookupAndSend(remoteIp);
        });
      }
    }
  });

  // L'état des modules (Spotify / TTS / Flash) demandé par le live dans le popup
  function sendModules() {
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    chrome.storage.local.get('modules', (s) => {
      const m = s.modules || {};
      socket.send(JSON.stringify({
        type: 'modules',
        modules: { spotify: m.spotify !== false, tts: m.tts !== false, flash: m.flash !== false }
      }));
    });
  }

  let sitePass = '';

  // --- Lecture TTS -----------------------------------------------------------
  // Le content script se contente de transférer le message au service worker.
  // La voix est jouée par la page « Lecteur TTS » de l'extension (audio.html),
  // page persistante activée une seule fois au clic : elle continue d'énoncer
  // les messages en arrière-plan, quel que soit l'onglet actif.
  function handleTtsMessage(text, lang) {
    try { chrome.runtime.sendMessage({ type: 'playTts', text, lang }); } catch {}
  }

  // --- Géolocalisation de la personne du chat Azar --------------------------
  // « webrtc-ip.js » (monde principal) capture l'adresse publique distante et
  // la remonte par window.postMessage. On la géolocalise avec la clé API saisie
  // dans le popup, puis on relaie le résultat au serveur, qui le diffuse aux
  // skippers (l'app C# l'affiche).
  let lastReportedIp = null;

  function wsSend(obj) {
    if (socket && socket.readyState === WebSocket.OPEN) {
      try { socket.send(JSON.stringify(obj)); return true; } catch {}
    }
    return false;
  }

  function geoLookupAndSend(ip) {
    chrome.storage.local.get('geoKey', ({ geoKey }) => {
      const sendIt = (geo) => wsSend({ type: 'notifyGeo', ip, geo });
      if (!geoKey) { sendIt(null); return; }
      const url = 'https://ip.multichat.cloud/api/geo/' + encodeURIComponent(ip) +
        '?key=' + encodeURIComponent(geoKey);
      fetch(url)
        .then((r) => (r.ok ? r.json() : null))
        .then((geo) => sendIt(geo))
        .catch(() => sendIt(null));
    });
  }

  function reportRemoteIp(ip) {
    if (!ip || ip === lastReportedIp) return;
    lastReportedIp = ip;
    try { chrome.storage.local.set({ remoteIp: ip }); } catch {}
    geoLookupAndSend(ip);
  }

  window.addEventListener('message', (e) => {
    const d = e.data;
    if (d && d.__azar === 'remote-ip' && typeof d.ip === 'string') reportRemoteIp(d.ip);
  });

  function readAndConnect() {
    chrome.storage.local.get(['room', 'role', 'connected', 'sitePass'], (s) => {
      room = (s.room || '').toUpperCase();
      sitePass = s.sitePass || '';
      const live = s.role === 'live' && !!s.connected;
      shouldConnect = live && !!room;
      if (shouldConnect) connect(); else { manualClose = true; try { socket?.close(); } catch {} socket = null; }
    });
  }

  chrome.storage.local.get(['room', 'role', 'connected', 'sitePass'], (s) => {
    room = (s.room || '').toUpperCase();
    sitePass = s.sitePass || '';
    const live = s.role === 'live' && !!s.connected;
    shouldConnect = live && !!room;
    if (shouldConnect) connect();
  });

  function connect() {
    if (!shouldConnect) return;
    if (socket && socket.readyState === WebSocket.OPEN) return;

    manualClose = false;
    try { socket?.close(); } catch {}
    setLive('connecting');
    socket = new WebSocket(SERVER);

    socket.addEventListener('open', () => {
      reconnectDelay = 1000;

      socket.send(JSON.stringify({ type: 'join', room, role: 'live', pass: sitePass }));
      sendModules();
      // Renvoie la dernière IP détectée (le skipper qui rejoint reçoit aussi
      // la géolocalisation en cours via le cache du serveur).
      chrome.storage.local.get('remoteIp', ({ remoteIp }) => {
        if (remoteIp && typeof remoteIp === 'string') geoLookupAndSend(remoteIp);
      });

      setLive('connected');
    });

    socket.addEventListener('message', (event) => {
      let msg;
      try { msg = JSON.parse(event.data); } catch { return; }
      if (msg.type === 'skip') {
        triggerAction('skip');
        showSkipToast(msg);
      }
      else if (msg.type === 'esc') triggerAction('esc');
      else if (msg.type === 'country') triggerCountry(msg.country);
      else if (msg.type === 'start') triggerAction('start');
      else if (msg.type === 'tts') {
        handleTtsMessage(msg.text || '', msg.lang || 'fr');
      }
      else if (msg.type === 'flash' || msg.type === 'flashStart' || msg.type === 'flashEnd') { /* affiché par l'overlay OBS */ }
    });

    socket.addEventListener('close', () => {
      setLive('offline');
      if (manualClose) return;
      scheduleReconnect();
    });

    socket.addEventListener('error', () => { if (!manualClose) setLive('error'); });
  }

  function scheduleReconnect() {
    if (reconnectTimer) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      reconnectDelay = Math.min(reconnectDelay * 2, 15000);
      if (shouldConnect) connect();
    }, reconnectDelay);
  }

  function triggerAction(action) {
    const now = Date.now();
    if (lastAction === action && now - lastActionTime < 1500) {
      
      return;
    }
    lastAction = action;
    lastActionTime = now;
    if (action === 'skip') performSkip();
    else if (action === 'esc') performEsc();
    else if (action === 'start') performStart();
  }

  // Envoie un log/notification au serveur -> relayé au skipper (affiché dans l'app)
  function sendLog(message) {
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    try { socket.send(JSON.stringify({ type: 'log', message })); } catch {}
  }

  function clickMatchButton(needleText, imgContain) {
    if (imgContain) {
      const imgs = document.querySelectorAll('img[src*="' + imgContain + '"]');
      for (const img of imgs) {
        const btn = img.closest('button[data-sentry-element="MatchButtonContainer"]');
        if (btn) { btn.click();  return true; }
      }
    }
    const buttons = document.querySelectorAll('button[data-sentry-element="MatchButtonContainer"]');
    for (const btn of buttons) {
      const title = btn.querySelector('[data-sentry-element="MatchButtonTitle"]');
      const text = (title ? title.innerText || title.textContent : btn.innerText || btn.textContent) || '';
      if (text.includes(needleText)) { btn.click();  return true; }
    }
    const all = document.querySelectorAll('button');
    const found = Array.from(all).find(b => {
      const t = b.innerText || b.textContent;
      return t && t.includes(needleText);
    });
    if (found) { found.click();  return true; }
    
    return false;
  }

  function performSkip() { clickMatchButton('Next Video Chat', 'icArrowRight'); }

  // Lance le chat vidéo depuis l'accueil : bouton "Lancer un chat vidéo" (MatchStartButton)
  function performStart() {
    if (isInChat()) { sendLog('Déjà en plein chat : impossible de lancer un nouveau chat.'); return; }
    const btn = document.querySelector('button[data-sentry-component="MatchStartButton"]');
    if (btn) { btn.click(); return; }
    const ok = clickMatchButton('Lancer un chat vidéo', 'icVideo-white');
    if (!ok) sendLog('Bouton "Lancer un chat vidéo" introuvable (êtes-vous à l\'accueil ?).');
  }

  function performEsc() {
    // 1) Bouton "End Video Chat" via le titre
    const buttons = document.querySelectorAll('button[data-sentry-element="MatchButtonContainer"]');
    for (const btn of buttons) {
      const title = btn.querySelector('[data-sentry-element="MatchButtonTitle"]');
      const text = (title ? title.innerText || title.textContent : btn.innerText || btn.textContent) || '';
      if (text.includes('End Video Chat') && !text.includes('Next Video Chat')) {
        btn.click();
        
        return true;
      }
    }

    // 2) Bouton contenant un span "esc" (indice visuel du bouton End)
    const allButtons = Array.from(document.querySelectorAll('button[data-sentry-element="MatchButtonContainer"]'));
    const escBtn = allButtons.find(btn => {
      const span = btn.querySelector('div[data-sentry-element="MatchButton"] span');
      const t = (span ? span.innerText || span.textContent : '') || '';
      return t.trim().toLowerCase() === 'esc';
    });
    if (escBtn) {
      escBtn.click();
      
      return true;
    }

    // 3) Fallback texte libre
    const all = document.querySelectorAll('button');
    const found = Array.from(all).find(b => {
      const t = b.innerText || b.textContent;
      return t && t.includes('End Video Chat') && !t.includes('Next Video Chat');
    });
    if (found) {
      found.click();
      
      return true;
    }

    
    return false;
  }

  const COUNTRY_NAMES = {
    BR: 'Brésil', TR: 'Turquie', DE: 'Allemagne', TH: 'Thaïlande', IT: 'Italie',
    PH: 'Philippines', ES: 'Espagne', FR: 'France', AL: 'Albanie', DZ: 'Algérie',
    CO: 'Colombie', MA: 'Maroc', IN: 'Inde', SA: 'Arabie saoudite', MX: 'Mexique',
    RO: 'Roumanie', AR: 'Argentine', XK: 'Kosovo', KR: 'Corée du Sud', TN: 'Tunisie',
    ID: 'Indonésie', DO: 'République dominicaine', MK: 'Macédoine', CL: 'Chili',
    PE: 'Pérou', EC: 'Équateur', VN: 'Vietnam', CR: 'Costa Rica',
    LOCAL: 'Suisse et autres pays'
  };

  function isInChat() {
    const btns = document.querySelectorAll('button[data-sentry-element="MatchButtonContainer"]');
    for (const b of btns) {
      const visible = b.offsetWidth > 0 && b.offsetHeight > 0;
      if (!visible) continue;
      const t = b.innerText || b.textContent || '';
      if (t.includes('Next Video Chat') || t.includes('End Video Chat')) return true;
    }
    return false;
  }

  // Toast « L'utilisateur a été skip » affiché sur l'écran du live (design de
// l'extension : fond sombre translucide, coins arrondis, accent bleu).
let skipToastEl = null;
let skipToastTimer = null;

function showSkipToast(info) {
  const by = (info && info.fromIp) || '?';
  const country = (info && info.fromCountry) || 'inconnu';
  if (skipToastEl) skipToastEl.remove();
  const t = document.createElement('div');
  t.style.cssText = [
    'position:fixed;top:18px;left:50%;transform:translateX(-50%)',
    'z-index:2147483647;display:flex;align-items:center;gap:11px',
    'background:rgba(18,18,21,.94);border:1px solid rgba(42,42,48,.95)',
    'color:#e9e9ec;border-radius:12px;padding:11px 16px',
    'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif',
    'font-size:13px;line-height:1.45',
    'box-shadow:0 12px 38px rgba(0,0,0,.55);backdrop-filter:blur(8px) saturate(1.2)',
    'max-width:min(430px,92vw);opacity:1;pointer-events:none'
  ].join(';');
  const name = COUNTRY_NAMES[info.countryCode] || country;
  t.innerHTML =
    '<span style="flex:none;display:grid;place-items:center;width:30px;height:30px;border-radius:50%;' +
    'background:rgba(79,140,255,.16);border:1px solid rgba(79,140,255,.45)">' +
    '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="#6f9cff" stroke-width="2.5" ' +
    'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg></span>' +
    '<span>L\'utilisateur a été skip, par <strong>' + by + '</strong> et <strong>' + name + '</strong></span>';
  document.documentElement.appendChild(t);
  skipToastEl = t;
  clearTimeout(skipToastTimer);
  skipToastTimer = setTimeout(() => {
    if (!t.isConnected) return;
    t.style.transition = 'opacity .25s ease,transform .25s ease';
    t.style.opacity = '0';
    t.style.transform = 'translateX(-50%) translateY(-6px)';
    setTimeout(() => t.remove(), 260);
  }, 3200);
}

// Clique natif plus fiable qu'un .click() simple sur une app React
  function nativeClick(el) {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const opts = { bubbles: true, cancelable: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
    el.dispatchEvent(new MouseEvent('pointerdown', opts));
    el.dispatchEvent(new MouseEvent('mousedown', opts));
    el.dispatchEvent(new MouseEvent('pointerup', opts));
    el.dispatchEvent(new MouseEvent('mouseup', opts));
    el.dispatchEvent(new MouseEvent('click', opts));
    return true;
  }

  function getPrefButton() {
    const img = document.querySelector('img[src*="icLocation"]');
    if (img) return img.closest('button[data-sentry-element="Button"]') || img.closest('button') || img.parentElement;
    return null;
  }

  function isModalOpen() {
    return !!document.querySelector('[data-sentry-component="LocationPreferenceModal"]');
  }

  // Ouvre la modale pays : clique le bouton pays jusqu'à ce que la modale apparaisse.
  // On tente le clic à chaque itération dès que le bouton existe (pas de blocage isInChat).
  function openCountryModal(code, attemptsLeft) {
    const pref = getPrefButton();
    if (pref) {
      // double tentative : .click() natif du bouton + dispatchEvent
      pref.click();
      nativeClick(pref);
    } else if (attemptsLeft % 10 === 0) {
      
    }
    if (isModalOpen()) {
      
      selectCountry(code, 8);
    } else if (attemptsLeft > 0) {
      setTimeout(() => openCountryModal(code, attemptsLeft - 1), 700);
    } else {
      
    }
  }

  // Clique le pays désiré puis Enregistrer (FILTER_SAVE)
  function selectCountry(code, attemptsLeft) {
    const modal = document.querySelector('[data-sentry-component="LocationPreferenceModal"]');
    if (!modal) {
      if (attemptsLeft <= 0) {  return; }
      setTimeout(() => selectCountry(code, attemptsLeft - 1), 400);
      return;
    }

    const name = COUNTRY_NAMES[code];
    const options = Array.from(modal.querySelectorAll('label[data-sentry-component="LocationOptionItem"]'));

    let target = null;
    for (const opt of options) {
      const input = opt.querySelector('input[type="radio"]');
      if (input && input.value.toUpperCase() === code) { target = opt; break; }
    }
    if (!target) {
      target = options.find(opt => {
        const t = ((opt.innerText || opt.textContent) || '');
        return name && t.trim() === name;
      });
    }
    if (!target) {
      const generic = code === 'DEFAULT' ? 'Équilibré' : code === 'GLOBAL' ? 'Mondial' : null;
      if (generic) target = options.find(opt => ((opt.innerText || opt.textContent) || '').includes(generic));
    }
    if (!target) {
      
      return;
    }
    // Clique le radio de l'option (pas le label entier) pour éviter de
    // déclencher la case "Recommandé" de l'option "Suisse et autres pays".
    const radio = target.querySelector('input[type="radio"]');
    if (radio && radio.click) { radio.click(); }
    else { nativeClick(target); }
    

    // Valider avec le bouton "Enregistrer"
    setTimeout(() => {
      const save = modal.querySelector('#FILTER_SAVE');
      if (save) { nativeClick(save);  }
      else {  }
    }, 400);
  }

  // Demande de changement de pays, SANS reload.
  // Si on est en plein chat (boutons skip/esc présents) -> on refuse.
  // Sinon (à l'accueil, bouton pays présent) -> on exécute immédiatement.
  function performCountry(code) {
    code = (code || '').toUpperCase().trim();
    if (!code) return;

    if (isInChat()) {
      sendLog('Mettez fin au chat avant de changer de pays (boutons skip/esc présents).');
      return;
    }

    if (!getPrefButton()) {
      sendLog('Bouton pays introuvable : changement de pays ignoré.');
      return;
    }

    openCountryModal(code, 30);
  }

  function triggerCountry(code) {
    const now = Date.now();
    if (lastAction === 'country:' + code && now - lastActionTime < 1500) return;
    lastAction = 'country:' + code;
    lastActionTime = now;
    performCountry(code);
  }
})();
