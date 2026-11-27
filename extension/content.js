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

  let v2Port = null;
  const v2Audio = new SessionAudioRouter({ mediaDevices: navigator.mediaDevices,
    elements: () => document.querySelectorAll('video, audio') });
  chrome.runtime.onConnect.addListener(port => {
    const senderUrl = port.sender?.url || '';
    if (port.name !== 'azar-v2-host' || port.sender?.id !== chrome.runtime.id ||
        senderUrl.split('?')[0] !== chrome.runtime.getURL('session-host.html')) return;
    if (v2Port) { port.postMessage({ type: 'rejected', code: 'target_unavailable' }); return; }
    v2Port = port;
    let audioEpoch = 0;
    port.onDisconnect.addListener(() => {
      if (v2Port !== port) return;
      v2Port = null;
      audioEpoch++;
      v2Audio.stop().catch(() => console.warn('Azar Remote: audio output restoration failed'));
    });
    chrome.storage.local.get('connected').then(({ connected }) => {
      if (v2Port !== port) return;
      if (connected) { port.postMessage({ type: 'rejected', code: 'legacy_active' }); port.disconnect(); return; }
      port.postMessage({ type: 'ready' });
    });
    port.onMessage.addListener(async msg => {
      if (v2Port !== port || !msg) return;
      if (['audio_list', 'audio_route', 'audio_stop'].includes(msg.type)) {
        if (!Number.isSafeInteger(msg.id) || msg.id <= 0) return;
        const epoch = msg.type === 'audio_stop' ? ++audioEpoch : audioEpoch;
        const reply = result => {
          if (v2Port === port && epoch === audioEpoch) port.postMessage({ type: 'audio_result', id: msg.id, ...result });
        };
        try {
          if (msg.type === 'audio_stop') await v2Audio.stop();
          else {
            const { connected } = await chrome.storage.local.get('connected');
            if (v2Port !== port || epoch !== audioEpoch || connected) return;
            if (msg.type === 'audio_list') {
              reply({ outputs: await v2Audio.outputs() });
              return;
            }
            const count = await v2Audio.route(msg.output);
            if (!count) { await v2Audio.stop(); throw new Error('audio_no_media'); }
            reply({ count });
            return;
          }
          reply({});
        } catch (error) {
          const code = ['audio_unsupported', 'audio_output', 'audio_busy', 'audio_no_media',
            'audio_cancelled', 'audio_restore_failed'].includes(error.message) ? error.message : 'audio_failed';
          reply({ code });
        }
        return;
      }
      if (msg.type !== 'command') return;
      const { connected } = await chrome.storage.local.get('connected');
      if (v2Port !== port || connected) return;
      const action = { next: 'skip', start: 'start', stop: 'esc' }[msg.action];
      if (!['skip', 'start', 'esc'].includes(action)) return;
      triggerAction(action);
      port.postMessage({ type: 'action', action: msg.action, accepted: true });
    });
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.connected?.newValue && v2Port) v2Port.disconnect();
  });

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

  if (shouldConnect) ensureChatObserver();

  function connect() {
    if (!shouldConnect) return;
    if (socket && socket.readyState === WebSocket.OPEN) return;

    manualClose = false;
    try { socket?.close(); } catch {}
    setLive('connecting');
    socket = new WebSocket(SERVER);

    socket.addEventListener('open', () => {
      reconnectDelay = 1000;

      ensureChatObserver(); // surveille la messagerie pour le relais des messages
      syncChatStateNow();   // envoie l'état réel (conversation / messagerie)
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
      else if (msg.type === 'chat') performChat(msg);
      else if (msg.type === 'volume') setVolume(msg.volume);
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
    syncChatStateNow(); // le skip/esc modifie l'état réel de la page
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

  // --- Messagerie de la conversation (ouvrir/fermer + écrire + envoyer) ------
  // Sélecteurs d'Azar desktop actuels :
  //  - Bouton messagerie visible pendant la conv : « ChatMessageChip » (icône
  //    message, svg IcMessageFill). Un clic OUVRE la messagerie.
  //  - Messagerie ouverte = ce bouton a disparu ; apparaissent le bouton de
  //    repli « CollapseButton » (chevron bas, IcChevronDownBold) et la zone de
  //    saisie « ChatInputDesktop » (textarea « Saisis ton message »).
  // Un élément est-il réellement affiché (Azar garde des nodes masqués dans le DOM).
  function isVisibleEl(el) {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function getMessageChip() {
    const chip = document.querySelector('[data-sentry-element="ChatMessageChip"]');
    if (isVisibleEl(chip)) return chip;
    const svg = document.querySelector('svg[data-sentry-element="IcMessageFill"]');
    if (isVisibleEl(svg)) {
      const owner = svg.closest('[role="button"],button');
      return owner || svg;
    }
    return null;
  }

  function getChatInput() {
    let el = document.querySelector('textarea[data-sentry-component="ChatInputDesktop"]');
    if (!el) el = document.querySelector('textarea[data-sentry-element="Input"]');
    if (!el) el = document.querySelector('textarea[placeholder*="message" i]');
    return isVisibleEl(el) ? el : null;
  }

  function getCollapseButton() {
    const el = document.querySelector('button[data-sentry-element="CollapseButton"]');
    return isVisibleEl(el) ? el : null;
  }

  // La messagerie est réellement ouverte : le bouton message est visible (boite
  // REPLIÉE) OU, à l'ouvert, le bouton de repli / la zone de saisie sont AFFICHÉS.
  // On ne base jamais l'état sur des nodes cachés (false positif -> toggle inopérant).
  function isChatOpen() {
    if (!isInChat()) return false;
    if (getMessageChip()) return false; // bouton « ouvrir » visible = boite fermée
    return !!getCollapseButton() || !!getChatInput();
  }

  // Écrit du texte dans la zone de saisie. Le composant React lit la valeur via
  // son propre gestionnaire : on passe par le setter natif + événement input.
  function writeChatText(input, text) {
    input.focus();
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    if (setter) setter.call(input, text);
    else input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  // Envoi du message : appui Entrée sur la zone (comportement Azar), puis clic
  // sur un éventuel bouton d'envoi visible (« envoyer » / « send »).
  function sendChatText(input) {
    const fmt = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true };
    input.dispatchEvent(new KeyboardEvent('keydown', fmt));
    input.dispatchEvent(new KeyboardEvent('keyup', fmt));
    const sendBtn = document.querySelector('button[aria-label*="envoyer" i]') ||
      document.querySelector('button[data-sentry-element*="Send"]') ||
      Array.from(document.querySelectorAll('button')).find((b) =>
        /envoyer|send/i.test((b.getAttribute('aria-label') || b.title || (b.innerText || '').trim() || ''))
      );
    if (sendBtn) nativeClick(sendBtn);
  }

  // Commande « chat » reçue du serveur (déclenchée depuis l'app skipper).
  // Ne fonctionne QUE pendant une conversation (boutons skip/esc présents).
  //  - { "text": "…" }                  : ouvre la boite puis écrit le texte
  //  - { "text": "…", "send": true }    : écrit puis envoie le message (Entrée)
  //  - { "open": true } / { "open": false } : ouvre / ferme la messagerie
  //  - { "toggle": true } ou {}         : bascule ouvert/fermé
  //
  // Chaque échec est signalé au serveur via { type:"chatError", code } pour que
  // l'app skipper gère l'erreur (pas d'état optimiste trompeur).

  // Erreur de messagerie : structurée (chatError) + visible dans le fil de logs.
  function sendChatError(code, message) {
    wsSend({ type: 'chatError', code, message });
    sendLog(message);
  }

  // État réel de la page live (conversation + messagerie), renvoyé au serveur
  // qui le diffuse aux skippers. Permet à l'app d'afficher « Conversation en
  // cours » et l'ouverture de la boite sur l'état VRAI (pas un toggle local).
  let liveStateTimer = null;
  let lastLiveState = null;

  function reportLiveState(force) {
    const state = { inChat: isInChat(), chatOpen: isChatOpen() };
    const key = state.inChat + '/' + state.chatOpen;
    if (force || key !== lastLiveState) {
      lastLiveState = key;
      wsSend({ type: 'liveState', inChat: state.inChat, chatOpen: state.chatOpen });
    }
    if (liveStateTimer) clearTimeout(liveStateTimer);
    liveStateTimer = setTimeout(() => reportLiveState(false), 800);
  }

  // Re-synchronise l'état messagerie : immédiatement puis après le rendu React
  // (le clic prend effet en asynchrone — le second report capture le vrai état).
  function syncChatStateNow() {
    reportLiveState(true);
    setTimeout(() => reportLiveState(true), 500);
  }

  function performChat(msg) {
    // La présence des boutons skip/esc peut être transitoire pendant un
    // re-render React : on re-vérifie un court instant avant de renvoyer
    // not_in_chat (le live est en conversation, les boutons sont là).
    const run = () => applyChatCommand(msg);
    if (isInChat()) return run();
    setTimeout(() => (isInChat() ? run() : sendChatError('not_in_chat', 'Messagerie inaccessible : pas de conversation en cours (boutons skip/esc absents).')), 350);
  }

  function applyChatCommand(msg) {

    // 1) Écrire (et éventuellement envoyer) un message.
    if (typeof msg.text === 'string' && msg.text.length > 0) {
      const fillAndMaybeSend = () => {
        const input = getChatInput();
        if (!input) { sendChatError('no_textarea', 'Zone de saisie du message introuvable.'); return; }
        writeChatText(input, msg.text);
        if (msg.send) sendChatText(input);
        sendLog('Chat ' + (msg.send ? 'envoyé' : 'écrit') + ' : ' + msg.text.slice(0, 60) + (msg.text.length > 60 ? '…' : ''));
      };
      if (isChatOpen()) {
        fillAndMaybeSend();
      } else {
        const chip = getMessageChip();
        if (!chip) { sendChatError('no_chat_button', 'Bouton messagerie introuvable dans la conversation.'); return; }
        nativeClick(chip); // laisse React afficher la zone avant d'écrire
        setTimeout(fillAndMaybeSend, 400);
      }
      syncChatStateNow();
      return;
    }

    // 2) Ouvrir / fermer la messagerie (bascule par défaut, sinon suivre open).
    const toggle = typeof msg.open === 'boolean'
      ? msg.open === true
      : typeof msg.toggle === 'boolean' ? msg.toggle : !isChatOpen();
    if (toggle) {
      if (!isChatOpen()) {
        const chip = getMessageChip();
        if (chip) { nativeClick(chip); sendLog('Messagerie ouverte.'); }
        else sendChatError('no_chat_button', 'Bouton messagerie introuvable dans la conversation.');
      }
    } else if (isChatOpen()) {
      const collapse = getCollapseButton();
      if (collapse) { nativeClick(collapse); sendLog('Messagerie fermée.'); }
      else sendChatError('no_collapse', 'Bouton de repli de la messagerie introuvable.');
    }
    syncChatStateNow();
  }

  // --- Volume de la conversation (contrôle DIRECT par les skippers) ----------
  // Le live étant connecté via l'extension, chaque skipper règle le volume
  // (0-100) avec sa barre : chaque valeur est appliquée en temps réel sur les
  // éléments <video>/<audio> de la page Azar (le flux du partenaire).
  // Léger : on garde la liste des éléments déjà vus et on ne rescanne la page
  // qu'en arrière-plan (1,5 s) pour récupérer d'éventuels nouveaux éléments.
  let targetVolume = null;   // 0-100 ; null = jamais réglé
  let seenMedia = new Set();
  let mediaScanTimer = null;

  function applyVolume() {
    if (targetVolume === null) return;
    const vol = targetVolume / 100;
    for (const el of seenMedia) {
      if (!el.isConnected) { seenMedia.delete(el); continue; }
      try { if (el.volume !== vol) el.volume = vol; } catch {}
    }
  }

  function scanMedia() {
    for (const el of document.querySelectorAll('video, audio')) seenMedia.add(el);
    applyVolume();
    mediaScanTimer = setTimeout(scanMedia, 1500);
  }

  function setVolume(percent) {
    const n = Math.round(Number(percent));
    if (!Number.isFinite(n)) return;
    targetVolume = Math.max(0, Math.min(100, n));
    if (mediaScanTimer) { clearTimeout(mediaScanTimer); mediaScanTimer = null; }
    scanMedia(); // rescan + application immédiate
  }

  // --- Scraping de la messagerie (recréer la boite de chat côté app) --------
  // Quand la messagerie est ouverte, on observe la page et chaque nouveau
  // message visible est relayé au serveur en { type:"chatIn", text, from } pour
  // que l'app skipper recrée la boite de chat en temps réel.
  // « from » : "partner" (à gauche) ou "me" (à droite, message du live).
  const chatSeen = new Map();                       // hashtext -> nb d'occurrences
  const CHAT_SEEN_MAX = 400;
  let chatObs = null;
  let chatObsDebounce = null;

  function chatKey(text, from) { return from + '|' + text; }

  function findChatListEl() {
    let el = document.querySelector('[data-sentry-component="ChatList"]') ||
      document.querySelector('[data-sentry-element="ChatList"]');
    if (!el) el = document.querySelector('[data-sentry-element="OpenedChattingContent"]');
    if (!el) el = document.querySelector('[data-sentry-element="ChattingWrap"], [data-sentry-component="ChattingWrap"]');
    return el;
  }

  // Orientation Azar : les messages du live sont à droite, ceux du partenaire
  // à gauche. Retourne "partner" ou "me" selon la position du bloc.
  function chatFrom(block) {
    const r = block.getBoundingClientRect();
    if (!r.width && !r.height) return 'partner';
    const list = findChatListEl();
    const box = list ? list.getBoundingClientRect() : null;
    const center = (box && box.width) ? box.left + box.width / 2 : window.innerWidth / 2;
    const mid = r.left + r.width / 2;
    const margin = Math.max(24, (box && box.width ? box.width * 0.1 : 48));
    return (mid > center + margin) ? 'me' : 'partner';
  }

  function collectChatBlocks() {
    const list = findChatListEl();
    if (!list) return [];
    let blocks = Array.from(list.querySelectorAll(
      '[data-sentry-element*="MessageContent"], [data-sentry-component*="MessageContent"], [data-sentry-element*="ChatMessage"], [data-sentry-component*="ChatMessage"], [data-sentry-element="MessageBubble"]'
    )).filter((el) => (el.innerText || el.textContent || '').trim().length > 0);
    if (!blocks.length) {
      // Repli : blocs texte directement sous le wrapper ChattingWrap.
      const wrap = list.querySelector('[data-sentry-element="ChattingWrap"]') || list;
      blocks = Array.from(wrap.children).filter((el) => {
        const t = (el.innerText || el.textContent || '').trim();
        return t.length > 0 &&
          !t.includes('Ta sécurité est importante pour Azar') &&
          el.querySelectorAll('[data-sentry-element], [data-sentry-component]').length === 0;
      });
    }
    return blocks;
  }

  function scrapeAndSendChat() {
    if (!isChatOpen()) return;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    const blocks = collectChatBlocks();
    if (!blocks.length) return;
    for (const b of blocks) {
      const text = (b.innerText || b.textContent || '').trim();
      if (!text) continue;
      const from = chatFrom(b);
      const key = chatKey(text, from);
      const seen = chatSeen.get(key) || 0;
      chatSeen.set(key, seen + 1);
      if (seen > 0) continue;          // déjà envoyé (cas des re-renders React)
      if (chatSeen.size > CHAT_SEEN_MAX) chatSeen.clear();
      wsSend({ type: 'chatIn', text, from });
    }
  }

  function ensureChatObserver() {
    if (chatObs) return;
    chatObs = new MutationObserver(() => {
      if (chatObsDebounce) return;
      chatObsDebounce = setTimeout(() => {
        chatObsDebounce = null;
        reportLiveState();             // attrape les transitions ouvrir/fermer (même sans commande)
        if (isChatOpen()) scrapeAndSendChat();
      }, 250);
    });
    chatObs.observe(document.documentElement || document.body, { childList: true, subtree: true });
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
    const isVisible = (el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const inText = (t) => /next video chat|end video chat/i.test(t || '');
    // 1) Sélecteur officiel Azar (évolue avec l'UI, on ne s'y fie pas seul)
    for (const b of document.querySelectorAll('button[data-sentry-element="MatchButtonContainer"]')) {
      if (isVisible(b) && inText(b.innerText || b.textContent)) return true;
    }
    // 2) Repli texte libre, même logique que clickMatchButton (skip/esc marchent)
    for (const b of document.querySelectorAll('button')) {
      if (isVisible(b) && inText(b.innerText || b.textContent)) return true;
    }
    // 3) Indices messagerie : chip message / zone de saisie, présents seulement
    //    pendant un chat vidéo (utile si le libellé des boutons change).
    return !!(getMessageChip() || getChatInput());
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
