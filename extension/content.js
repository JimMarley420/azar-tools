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

  // Réagir aux changements de config du popup (room / connecté)
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.connected) {
      const on = !!changes.connected.newValue;
      if (on) { readAndConnect(); }
      else { manualClose = true; try { socket?.close(); } catch {} socket = null; }
    } else if (changes.room || changes.sitePass) {
      if (shouldConnect) { readAndConnect(); }
    }
  });

  let sitePass = '';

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
    socket = new WebSocket(SERVER);

    socket.addEventListener('open', () => {
      reconnectDelay = 1000;
      
      socket.send(JSON.stringify({ type: 'join', room, role: 'live', pass: sitePass }));
      
      chrome.storage.local.set({ connected: true });
    });

    socket.addEventListener('message', (event) => {
      let msg;
      try { msg = JSON.parse(event.data); } catch { return; }
      if (msg.type === 'skip') triggerAction('skip');
      else if (msg.type === 'esc') triggerAction('esc');
      else if (msg.type === 'country') triggerCountry(msg.country);
      else if (msg.type === 'start') triggerAction('start');
      else if (msg.type === 'flash' || msg.type === 'flashStart' || msg.type === 'flashEnd') { /* affiché par l'overlay OBS */ }
    });

    socket.addEventListener('close', () => {
      chrome.storage.local.set({ connected: false });
      if (manualClose) return;
      scheduleReconnect();
    });

    socket.addEventListener('error', () => {});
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
