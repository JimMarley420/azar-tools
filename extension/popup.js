(() => {
  const $ = (id) => document.getElementById(id);
  $('openV2').addEventListener('click', async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id) await chrome.tabs.create({ url: chrome.runtime.getURL('session-host.html') + '?tab=' + tab.id });
  });
  const roomEl = $('room');
  const powerEl = $('power');
  const spotifySub = $('spotifySub');
  const spotifyBadge = $('spotifyBadge');
  const spotifyConnect = $('spotifyConnect');
  const spotifyRetry = $('spotifyRetry');
  const copyOverlay = $('copyOverlay');
  const copyOverlayTxt = $('copyOverlayTxt');
  const copyGeoOverlay = $('copyGeoOverlay');
  const copyGeoOverlayTxt = $('copyGeoOverlayTxt');
  const toggleRoom = $('toggleRoom');
  const toast = $('toast');
  const statusLine = $('statusLine');
  const passField = $('passField');
  const passEl = $('pass');
  const audioSub = $('audioSub');
  const audioBadge = $('audioBadge');
  const selectAudio = $('selectAudio');
  const modSpotify = $('modSpotify');
  const modTts = $('modTts');
  const modFlash = $('modFlash');
  const geoKey = $('geoKey');
  const geoSub = $('geoSub');
  const geoBadge = $('geoBadge');

  const OVERLAY_BASE = 'https://azar.multichat.cloud/overlay';
  const GEO_OVERLAY_BASE = 'https://azar.multichat.cloud/geo';
  const STATUS_URL = 'https://azar.multichat.cloud/spotify/status';
  const LOGIN_URL = 'https://azar.multichat.cloud/spotify/login';

  // --- État ---
  let room = '';
  let sitePass = '';
  let connected = false; // volonté (interrupteur)
  let liveState = 'offline'; // état réel du socket (connecting | connected | error | offline)
  let spotify = 'loading'; // loading | connected | disconnected | error
  let showingRoom = false;
  let toastTimer = null;
  let audioOutput = null; // { deviceId, label }
  let modules = { spotify: true, tts: true, flash: true };
  let geoApiKey = '';
  let remoteIp = '';

  // --- Chargement initial ---
  chrome.storage.local.get(['room', 'sitePass', 'connected', 'role', 'spotify', 'audioOutput', 'modules', 'liveState', 'geoKey', 'remoteIp'], (v) => {
    room = (v.room || '').toUpperCase();
    connected = v.role === 'live' && !!v.connected;
    liveState = v.liveState || 'offline';
    sitePass = v.sitePass || '';
    if (v.spotify === true) spotify = 'connected';
    if (v.spotify === false) spotify = 'disconnected';
    if (v.audioOutput && (v.audioOutput.deviceId || v.audioOutput.label)) audioOutput = v.audioOutput;
    if (v.modules) modules = { spotify: v.modules.spotify !== false, tts: v.modules.tts !== false, flash: v.modules.flash !== false };
    geoApiKey = v.geoKey || '';
    remoteIp = v.remoteIp || '';

    syncRoomField();
    syncPassField();
    renderAudio();
    renderModules();
    renderGeo();
    powerEl.checked = connected;
    renderAll();
  });

  function syncPassField() {
    if (sitePass) {
      passField.classList.add('hidden');
    } else {
      passField.classList.remove('hidden');
      passEl.value = '';
    }
  }

  passEl.addEventListener('input', () => {
    sitePass = passEl.value.trim();
    if (sitePass) chrome.storage.local.set({ sitePass });
  });

  // --- Sortie audio (TTS des skippers) ---
  function renderAudio() {
    if (audioOutput) {
      audioSub.textContent = audioOutput.label || 'Sortie sélectionnée';
      audioBadge.textContent = 'OK';
      audioBadge.className = 'badge on';
    } else {
      audioSub.textContent = 'Aucune sortie sélectionnée';
      audioBadge.textContent = '—';
      audioBadge.className = 'badge none';
    }
  }

  function setAudioOutput(dev) {
    audioOutput = dev;
    chrome.storage.local.set({ audioOutput: dev });
    renderAudio();
  }

  selectAudio.addEventListener('click', async () => {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
      showToast('Sélection de sortie non supportée par ce navigateur.', 'err');
      return;
    }
    // 1) Sélecteur natif Chrome/Firefox (selectAudioOutput)
    if (navigator.mediaDevices.selectAudioOutput) {
      try {
        const device = await navigator.mediaDevices.selectAudioOutput();
        setAudioOutput({ deviceId: device.deviceId, label: (device.label || 'Sortie sélectionnée') });
        showToast('Sortie audio : ' + (device.label || 'sélectionnée'), '');
      } catch (e) {
        showToast('Sélection annulée.', 'err');
      }
      return;
    }
    // 2) Opera GX… : le sélecteur natif est indisponible, on ouvre la page
    //    de sélection (onglet) qui liste les vraies sorties avec leurs noms.
    chrome.tabs.create({ url: chrome.runtime.getURL('audio.html'), active: true });
    showToast('Liste des sorties ouverte dans un nouvel onglet.', '');
  });

  // --- Modules autorisés aux skippers ---
  function renderModules() {
    modSpotify.checked = modules.spotify;
    modTts.checked = modules.tts;
    modFlash.checked = modules.flash;
  }

  function saveModules() {
    const prev = Object.assign({}, modules);
    modules = { spotify: modSpotify.checked, tts: modTts.checked, flash: modFlash.checked };
    chrome.storage.local.set({ modules });
    // Basculer le module TTS lance/ferme le lecteur audio : pas de système
    // audio en arrière-plan si le live ne l'autorise pas.
    if (modules.tts !== prev.tts) {
      if (modules.tts) {
        if (connected) { try { chrome.runtime.sendMessage({ type: 'ensurePlayer' }); } catch {} }
      } else {
        try { chrome.runtime.sendMessage({ type: 'closePlayer' }); } catch {}
      }
    }
  }
  modSpotify.addEventListener('change', saveModules);
  modTts.addEventListener('change', saveModules);
  modFlash.addEventListener('change', saveModules);

  // --- Géolocalisation du partenaire Azar ---
  geoKey.addEventListener('input', () => {
    geoApiKey = geoKey.value.trim();
    chrome.storage.local.set({ geoKey: geoApiKey });
  });

  function renderGeo() {
    geoKey.value = geoApiKey;
    if (remoteIp) {
      geoSub.textContent = 'IP détectée : ' + remoteIp + (geoApiKey ? ' — géo transmise aux skippers' : ' — ajoutez une clé API pour la géolocaliser');
      geoBadge.textContent = 'OK';
      geoBadge.className = 'badge on';
    } else {
      geoSub.textContent = 'En attente de la personne du chat…';
      geoBadge.textContent = '—';
      geoBadge.className = 'badge none';
    }
  }

  const EYE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';
  const EYE_OFF = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';
  const CHECK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';

  // --- Room masquée / œil ---
  function maskRoom(code) { return code ? '•'.repeat(code.length) : ''; }

  function syncRoomField() {
    roomEl.value = showingRoom ? room : maskRoom(room);
    toggleRoom.innerHTML = showingRoom ? EYE_OFF : EYE;
    toggleRoom.classList.toggle('on', showingRoom);
  }

  toggleRoom.addEventListener('click', () => {
    showingRoom = !showingRoom;
    syncRoomField();
    // replacer le curseur en fin de champ
    if (showingRoom) { roomEl.setSelectionRange(room.length, room.length); }
  });

  // Édition du code malgré les "•" : on compare à la taille pour ajouter/supprimer les vrais caractères
  roomEl.addEventListener('input', () => {
    const v = roomEl.value;
    if (showingRoom) {
      room = normalize(v);
    } else {
      const prevLen = room.length;
      if (v.length > prevLen) {
        room = normalize(room + v.slice(prevLen));
      } else if (v.length < prevLen) {
        room = room.slice(0, -1);
      }
    }
    syncRoomField();
    if (!connected) roomEl.setSelectionRange(roomEl.value.length, roomEl.value.length);
  });
  function normalize(s) { return s.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 32); }

  // --- Persistance room (avant chaque toggle) ---
  powerEl.addEventListener('change', () => {
    const next = powerEl.checked;
    if (next) {
      if (!room) {
        powerEl.checked = false;
        showToast('Entrez un code de room d\'abord.', 'err');
        return;
      }
      if (!audioOutput) {
        powerEl.checked = false;
        showToast('Choisissez d\'abord une sortie audio.', 'err');
        return;
      }
      if (!sitePass) {
        powerEl.checked = false;
        showToast('Entrez le mot de passe serveur.', 'err');
        return;
      }
      chrome.storage.local.set({ room, sitePass, role: 'live', connected: true }, () => {
        connected = true;
        syncPassField();
        renderAll();
      });
      // Ouvre la page « Lecteur TTS » uniquement si le module TTS est allumé
      // (sinon on ne lance pas de système audio inutile), puis vérifie qu'un
      // onglet Azar est ouvert.
      if (modules.tts) { try { chrome.runtime.sendMessage({ type: 'ensurePlayer' }); } catch {} }
      chrome.tabs.query({}, (tabs) => {
        const hasAzar = tabs.some((t) => /^https:\/\/([\w-]+\.)?azarlive\.com\//.test(t.url || ''));
        if (!hasAzar) showToast("Ouvrez l'appli Azar (azarlive.com) dans un onglet, sinon l'extension ne peut pas se connecter.", 'err');
      });
    } else {
      chrome.storage.local.set({ connected: false }, () => {
        connected = false;
        renderAll();
      });
      // Déconnexion : on ferme le lecteur TTS pour ne pas laisser l'audio
      // tourner en arrière-plan pour rien.
      try { chrome.runtime.sendMessage({ type: 'closePlayer' }); } catch {}
    }
  });

  // --- Écoute des changements venant de content.js ---
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.connected) {
      connected = !!changes.connected.newValue;
      powerEl.checked = connected;
      renderAll();
    }
    if (changes.liveState) {
      liveState = changes.liveState.newValue || 'offline';
      renderStatus();
    }
    if (changes.spotify) {
      spotify = changes.spotify.newValue === true ? 'connected' : 'disconnected';
      renderSpotify();
    }
    if (changes.room) {
      room = (changes.room.newValue || '').toUpperCase();
      syncRoomField();
    }
    if (changes.audioOutput) {
      audioOutput = changes.audioOutput.newValue || null;
      renderAudio();
    }
    if (changes.remoteIp) {
      remoteIp = changes.remoteIp.newValue || '';
      renderGeo();
    }
    if (changes.geoKey) {
      geoApiKey = changes.geoKey.newValue || '';
      renderGeo();
    }
  });

  // --- Spotify ---
  function checkSpotify() {
    if (spotify === 'connected') return;
    spotify = 'loading';
    renderSpotify();
    fetch(STATUS_URL)
      .then((r) => r.json())
      .then((d) => {
        spotify = d.connected ? 'connected' : 'disconnected';
        chrome.storage.local.set({ spotify: spotify === 'connected' });
        renderSpotify();
      })
      .catch(() => {
        spotify = 'error';
        renderSpotify();
      });
  }

  spotifyConnect.addEventListener('click', () => {
    chrome.tabs.create({ url: LOGIN_URL });
    showToast('Page d\'autorisation ouverte — connectez votre compte.', '');
    setTimeout(() => { spotify = 'loading'; checkSpotify(); }, 3500);
  });

  spotifyRetry.addEventListener('click', checkSpotify);

  setInterval(() => { if (spotify !== 'connected') checkSpotify(); }, 8000);

  // --- Overlay ---
  function overlayLink() {
    return (room && sitePass) ? `${OVERLAY_BASE}/v3/${encodeURIComponent(room)}/${encodeURIComponent(sitePass)}` : null;
  }

  copyOverlay.addEventListener('click', () => {
    const link = overlayLink();
    if (!link) return;
    navigator.clipboard.writeText(link).then(() => {
      copyOverlayTxt.innerHTML = CHECK + 'Lien copié';
      copyOverlay.classList.add('linked');
      setTimeout(() => { copyOverlayTxt.textContent = 'Copier le lien'; copyOverlay.classList.remove('linked'); }, 2000);
    }).catch(() => showToast('Copie impossible.', 'err'));
  });

  // --- Overlay géolocalisation (source OBS distincte : IP + infos) ---
  function geoOverlayLink() {
    return (room && sitePass) ? `${GEO_OVERLAY_BASE}/v3/${encodeURIComponent(room)}/${encodeURIComponent(sitePass)}` : null;
  }

  copyGeoOverlay.addEventListener('click', () => {
    const link = geoOverlayLink();
    if (!link) return;
    navigator.clipboard.writeText(link).then(() => {
      copyGeoOverlayTxt.innerHTML = CHECK + 'Lien copié';
      copyGeoOverlay.classList.add('linked');
      setTimeout(() => { copyGeoOverlayTxt.textContent = 'Copier le lien'; copyGeoOverlay.classList.remove('linked'); }, 2000);
    }).catch(() => showToast('Copie impossible.', 'err'));
  });

  // --- Rendu ---
  function renderAll() {
    renderStatus();
    renderSpotify();
    renderAudio();

    const link = overlayLink();
    copyOverlay.disabled = !link;
    const geoLink = geoOverlayLink();
    copyGeoOverlay.disabled = !geoLink;
    roomEl.disabled = connected;
    passEl.disabled = connected;
  }

  function renderStatus() {
    if (!connected) {
      statusLine.textContent = 'Hors ligne';
      statusLine.style.color = 'inherit';
      return;
    }
    const r = room ? ('room ' + room) : '';
    if (liveState === 'connected') {
      statusLine.textContent = '● Connecté · ' + r;
      statusLine.style.color = '#4cc26c';
    } else if (liveState === 'connecting') {
      statusLine.textContent = '● Connexion… · ' + r;
      statusLine.style.color = '#e0a93c';
    } else if (liveState === 'error') {
      statusLine.textContent = '● Échec de connexion — page Azar ouverte ?';
      statusLine.style.color = '#e05545';
    } else {
      statusLine.textContent = '● En attente — page Azar introuvable ?';
      statusLine.style.color = '#e0a93c';
    }
  }

  function renderSpotify() {
    if (spotify === 'loading') {
      spotifySub.textContent = 'Vérification…';
      spotifyBadge.textContent = '…';
      spotifyBadge.className = 'badge none';
      spotifyConnect.classList.add('hidden');
      spotifyRetry.classList.add('hidden');
    } else if (spotify === 'connected') {
      spotifySub.textContent = 'Compte relié — contrôle du lecteur';
      spotifyBadge.textContent = 'Connecté';
      spotifyBadge.className = 'badge on';
      spotifyConnect.classList.add('hidden');
      spotifyRetry.classList.add('hidden');
    } else if (spotify === 'error') {
      spotifySub.textContent = 'Serveur injoignable';
      spotifyBadge.textContent = 'Erreur';
      spotifyBadge.className = 'badge off';
      spotifyConnect.classList.add('hidden');
      spotifyRetry.classList.remove('hidden');
    } else {
      spotifySub.textContent = 'Reliez le compte Spotify du live';
      spotifyBadge.textContent = 'Non connecté';
      spotifyBadge.className = 'badge off';
      spotifyConnect.classList.remove('hidden');
      spotifyRetry.classList.add('hidden');
    }
  }

  function showToast(msg, cls) {
    toast.textContent = msg;
    toast.className = 'toast show' + (cls ? ' ' + cls : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toast.className = 'toast'; }, 3200);
  }
})();