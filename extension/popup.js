(() => {
  const $ = (id) => document.getElementById(id);
  const roomEl = $('room');
  const powerEl = $('power');
  const spotifySub = $('spotifySub');
  const spotifyBadge = $('spotifyBadge');
  const spotifyConnect = $('spotifyConnect');
  const spotifyRetry = $('spotifyRetry');
  const copyOverlay = $('copyOverlay');
  const copyOverlayTxt = $('copyOverlayTxt');
  const toggleRoom = $('toggleRoom');
  const toast = $('toast');
  const statusLine = $('statusLine');
  const passField = $('passField');
  const passEl = $('pass');

  const OVERLAY_BASE = 'https://azar.multichat.cloud/overlay';
  const STATUS_URL = 'https://azar.multichat.cloud/spotify/status';
  const LOGIN_URL = 'https://azar.multichat.cloud/spotify/login';

  // --- État ---
  let room = '';
  let sitePass = '';
  let connected = false;
  let spotify = 'loading'; // loading | connected | disconnected | error
  let showingRoom = false;
  let toastTimer = null;

  // --- Chargement initial ---
  chrome.storage.local.get(['room', 'sitePass', 'connected', 'role', 'spotify'], (v) => {
    room = (v.room || '').toUpperCase();
    connected = v.role === 'live' && !!v.connected;
    sitePass = v.sitePass || '';
    if (v.spotify === true) spotify = 'connected';
    if (v.spotify === false) spotify = 'disconnected';

    syncRoomField();
    syncPassField();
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
    } else {
      chrome.storage.local.set({ connected: false }, () => {
        connected = false;
        renderAll();
      });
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
    if (changes.spotify) {
      spotify = changes.spotify.newValue === true ? 'connected' : 'disconnected';
      renderSpotify();
    }
    if (changes.room) {
      room = (changes.room.newValue || '').toUpperCase();
      syncRoomField();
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

  // --- Rendu ---
  function renderAll() {
    renderStatus();
    renderSpotify();

    const link = overlayLink();
    copyOverlay.disabled = !link;
    roomEl.disabled = connected;
    passEl.disabled = connected;
  }

  function renderStatus() {
    statusLine.textContent = connected ? `● Connecté · room ${room || '—'}` : 'Hors ligne';
    statusLine.style.color = connected ? '#4cc26c' : 'inherit';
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