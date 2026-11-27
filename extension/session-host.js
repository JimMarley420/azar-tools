(async () => {
  const language = await SessionLanguage.load();
  const t = key => SessionLanguage.text(language, key);
  SessionLanguage.apply(language);
  const $ = id => document.getElementById(id);
  const tabId = Number(new URLSearchParams(location.search).get('tab'));
  const labels = { next: t('next'), start: t('start'), stop: t('quit'), message: t('allowMessage') };
  let lastMessageMember = null;
  const synth = window.speechSynthesis;
  const Utterance = window.SpeechSynthesisUtterance;
  const speechSupported = typeof synth?.getVoices === 'function' &&
    typeof synth?.speak === 'function' && typeof synth?.cancel === 'function' && typeof Utterance === 'function';
  let utterance = null;
  let client = null, port = null, expiryTimer = null;
  let busy = false, pauseBusy = false, ending = false, targetReady = false, locallyPaused = false;
  let view = { state: 'idle', session: null };
  let message = '';
  const spotify = new SpotifySession();
  const spotifyActions = ['previous', 'play', 'pause', 'next'];
  let spotifyTimer = null;
  let spotifyRevision = 0;
  function spotifyAvailable() {
    return !!port && view.state === 'active' && !ending && !locallyPaused && !view.session?.paused;
  }
  function resetSpotify() {
    spotifyRevision++;
    clearTimeout(spotifyTimer);
    spotifyTimer = null;
    spotify.disconnect();
    $('spotify-feedback').textContent = '';
    $('spotify-player-feedback').textContent = '';
  }
  function renderSpotify() {
    const available = spotifyAvailable();
    if (!available && (spotify.connected || spotify.busy || spotifyTimer !== null)) resetSpotify();
    $('spotify-settings').hidden = !available;
    $('spotify-player').hidden = !available || !spotify.connected;
    $('spotify-connect').disabled = !available || spotify.busy || spotify.connected;
    $('spotify-client-id').disabled = spotify.busy || spotify.connected;
    $('spotify-disconnect').hidden = !spotify.connected && !spotify.busy;
    for (const action of spotifyActions) $('spotify-' + action).disabled = !available || !spotify.connected || spotify.busy;
  }
  function spotifyError(error) {
    const code = error?.message;
    return ['spotify_client', 'spotify_permission', 'spotify_expired', 'spotify_forbidden', 'spotify_device', 'spotify_rate'].includes(code)
      ? t(code) : t('spotifyError');
  }
  $('spotify-redirect').value = spotify.redirectUri;
  $('spotify-connect').onclick = async () => {
    if (!spotifyAvailable() || spotify.busy || spotify.connected) return;
    const revision = ++spotifyRevision;
    $('spotify-feedback').textContent = '';
    const pending = spotify.connect($('spotify-client-id').value.trim());
    renderSpotify();
    try {
      await pending;
      if (revision !== spotifyRevision || !spotifyAvailable()) return;
      $('spotify-feedback').textContent = t('spotifyConnected');
      // Token lifetime is capped at an hour; reauthorization is intentional.
      const checkExpiry = () => {
        if (revision !== spotifyRevision) return;
        if (spotify.connected) spotifyTimer = setTimeout(checkExpiry, 1000);
        else {
          resetSpotify();
          $('spotify-feedback').textContent = t('spotify_expired');
          renderSpotify();
        }
      };
      spotifyTimer = setTimeout(checkExpiry, 1000);
    } catch (error) {
      if (revision === spotifyRevision) $('spotify-feedback').textContent = spotifyError(error);
    } finally { renderSpotify(); }
  };
  $('spotify-disconnect').onclick = () => { resetSpotify(); renderSpotify(); };
  for (const action of spotifyActions) {
    $('spotify-' + action).onclick = async () => {
      if (!spotifyAvailable() || !spotify.connected || spotify.busy) return;
      const revision = spotifyRevision;
      $('spotify-player-feedback').textContent = '';
      const pending = spotify.command(action);
      renderSpotify();
      try {
        await pending;
        if (revision === spotifyRevision) $('spotify-player-feedback').textContent = t('spotifySent');
      } catch (error) {
        if (revision === spotifyRevision) {
          const feedback = spotifyError(error);
          if (spotify.connected) $('spotify-player-feedback').textContent = feedback;
          else { resetSpotify(); $('spotify-feedback').textContent = feedback; }
        }
      } finally { renderSpotify(); }
    };
  }
  const localGrants = new Map();
  const rows = new Map();
  const errors = {
    invalid_endpoint: t('invalidEndpoint'),
    disconnected: t('disconnected'),
    resume_expired: t('sessionExpired'),
    connection_failed: t('unreachable'),
    connect_timeout: t('connectTimeout'),
    request_timeout: t('requestTimeout'),
    capacity: t('capacity'),
    session_closed: t('sessionClosed'),
    revoked: t('accessRevoked'),
    legacy_active: t('legacyActive'),
    target_unavailable: t('targetUnavailable'),
  };
  function errorText(code) { return errors[code] || t('retry'); }
  function clearInvite() {
    clearTimeout(expiryTimer);
    $('token').value = '';
    $('token').type = 'password';
    $('reveal').textContent = t('show');
    $('copy').disabled = true;
    $('expiry').textContent = '';
    $('invitation').hidden = true;
  }
  function canReadMessage() {
    return speechSupported && $('speech-enabled').checked && !!lastMessageMember && !!port &&
      view.state === 'active' && !ending && !locallyPaused && !view.session?.paused &&
      localGrants.get(lastMessageMember)?.includes('message') &&
      view.session?.members.some(g => g.id === lastMessageMember && g.connected && g.role === 'guest' &&
        g.capabilities.includes('message'));
  }
  function renderSpeech() {
    const enabled = !!canReadMessage();
    $('read-message').hidden = !enabled || !!utterance;
    $('read-message').disabled = !enabled || !!utterance;
    $('stop-speech').hidden = !enabled || !utterance;
    $('stop-speech').disabled = !enabled || !utterance;
  }
  function stopSpeech() {
    const playing = utterance;
    utterance = null;
    if (playing) synth.cancel();
    $('speech-feedback').textContent = '';
    renderSpeech();
  }
  function readMessage() {
    if (!canReadMessage() || utterance) return;
    $('speech-feedback').textContent = '';
    try {
      const voice = synth.getVoices().find(v => v.localService === true &&
        v.lang.toLowerCase().split('-')[0] === language);
      if (!voice) {
        $('speech-feedback').textContent = t('speechNoVoice');
        return;
      }
      const current = new Utterance($('private-message').textContent);
      current.voice = voice;
      current.lang = voice.lang;
      utterance = current;
      current.onend = current.onerror = event => {
        if (utterance !== current) return;
        utterance = null;
        $('speech-feedback').textContent = event.type === 'error' ? t('speechError') : '';
        renderSpeech();
      };
      synth.speak(current);
      renderSpeech();
    } catch {
      stopSpeech();
      $('speech-feedback').textContent = t('speechError');
    }
  }
  function clearPrivateMessage() {
    lastMessageMember = null;
    $('private-message').textContent = '';
    $('message-from').textContent = '';
    $('private-message-panel').hidden = true;
    stopSpeech();
  }
  function closePort() {
    const current = port;
    port = null;
    current?.disconnect();
  }
  function makeGuest(id) {
    const row = document.createElement('article');
    row.className = 'guest';
    const name = document.createElement('span');
    name.className = 'guest-name';
    const state = document.createElement('small');
    row.append(name, state);
    const permissions = document.createElement('div');
    permissions.className = 'permissions';
    const checks = Object.entries(labels).map(([key, text]) => {
      const label = document.createElement('label');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.addEventListener('change', () => {
        const serverGrants = view.session?.members.find(member => member.id === id)?.capabilities || [];
        const granted = (localGrants.get(id) || []).filter(key => serverGrants.includes(key));
        const capabilities = checkbox.checked ? [...granted, key] : granted.filter(value => value !== key);
        run(async () => {
          localGrants.set(id, granted.filter(value => capabilities.includes(value)));
          render();
          await client.request('permissions', { memberId: id, capabilities });
          if (!ending && view.state === 'active' && view.session.members.some(x => x.id === id)) {
            localGrants.set(id, capabilities);
          }
        });
      });
      label.append(checkbox, text);
      permissions.append(label);
      return { key, checkbox };
    });
    const revoke = document.createElement('button');
    revoke.className = 'danger';
    revoke.textContent = t('exclude');
    revoke.addEventListener('click', () => run(async () => {
      localGrants.delete(id);
      render();
      await client.request('revoke', { memberId: id });
    }));
    row.append(permissions, revoke);
    $('members').append(row);
    return { row, name, state, checks, revoke };
  }
  function renderGuests(active) {
    const guests = view.session?.members.filter(x => x.role === 'guest') || [];
    $('empty-guests').hidden = guests.length > 0;
    $('guest-count').textContent = String(guests.filter(x => x.connected).length) + t('onlineSuffix');
    if (lastMessageMember && (!active || ending || locallyPaused || view.session?.paused ||
        !localGrants.get(lastMessageMember)?.includes('message') ||
        !guests.some(g => g.id === lastMessageMember && g.connected && g.capabilities.includes('message')))) {
      clearPrivateMessage();
    }
    for (const [id, entry] of rows) {
      if (!guests.some(guest => guest.id === id)) {
        entry.row.remove();
        rows.delete(id);
        localGrants.delete(id);
      }
    }
    for (const guest of guests) {
      if (!rows.has(guest.id)) rows.set(guest.id, makeGuest(guest.id));
      const entry = rows.get(guest.id);
      entry.name.textContent = t('guestPrefix') + guest.id.slice(0, 8);
      entry.state.textContent = guest.connected ? t('connected') : t('offline');
      for (const { key, checkbox } of entry.checks) {
        checkbox.checked = (localGrants.get(guest.id) || []).includes(key) && guest.capabilities.includes(key);
        checkbox.disabled = busy || !active || ending;
      }
      entry.revoke.disabled = busy || !active || ending;
    }
  }
  function render(next = view) {
    view = next;
    const active = view.state === 'active';
    const idle = view.state === 'idle';
    const hasSession = !!view.session;
    const paused = locallyPaused || view.session?.paused;
    const status = ending ? 'ending' : active && paused ? 'paused' : view.state;
    $('status').dataset.state = status;
    $('status').textContent = ({ idle: t('offline'), connecting: t('connecting'), active: t('active'),
      reconnecting: t('reconnecting'), paused: t('paused'), ending: t('closing') })[status];
    $('feedback').textContent = message || (view.error ? errorText(view.error) : '');
    $('session-description').textContent = ending ? t('localStopped') :
      view.state === 'reconnecting' ? t('noReplay') :
      hasSession ? t('keepHostOpen') :
      t('createIntro');
    $('create').hidden = hasSession;
    $('create').disabled = busy || !idle || !targetReady || ending;
    $('endpoint').disabled = busy || !idle || ending;
    $('leave').hidden = !hasSession;
    $('leave').disabled = ending;
    $('pause').hidden = !hasSession;
    $('pause').disabled = pauseBusy || ending || (!active && locallyPaused);
    $('pause').textContent = paused ? (view.session?.paused ? t('resumeControl') : t('confirmPause')) : t('pause');
    $('controls').hidden = !hasSession;
    $('invite').disabled = busy || !active || ending;
    $('copy').disabled = busy || !active || ending || !$('token').value;
    $('reveal').disabled = !active || ending;
    $('speech-option').hidden = !speechSupported || !hasSession;
    $('speech-hint').hidden = !speechSupported || !hasSession;
    $('speech-enabled').disabled = !active || ending;
    if (idle) {
      $('speech-enabled').checked = false;
      clearPrivateMessage();
      clearInvite();
      localGrants.clear();
      locallyPaused = false;
      closePort();
      $('action').textContent = '';
    } else if (!active) {
      clearInvite();
    }
    renderGuests(active);
    renderSpeech();
    renderSpotify();
  }
  async function run(fn) {
    if (busy || ending) return;
    busy = true;
    message = '';
    render();
    try { await fn(); }
    catch (error) { message = errorText(error.message); }
    finally { busy = false; render(); }
  }
  async function verifyTarget() {
    if (!Number.isInteger(tabId) || tabId <= 0) throw new Error('target_unavailable');
    const tab = await chrome.tabs.get(tabId);
    const url = new URL(tab.url);
    if (url.protocol !== 'https:' || !(url.hostname === 'azarlive.com' || url.hostname.endsWith('.azarlive.com'))) {
      throw new Error('target_unavailable');
    }
    if ((await chrome.storage.local.get('connected')).connected) throw new Error('legacy_active');
  }
  async function target() {
    await verifyTarget();
    const current = chrome.tabs.connect(tabId, { name: 'azar-v2-host', frameId: 0 });
    port = current;
    current.onDisconnect.addListener(() => {
      if (port !== current) return;
      port = null;
      clearPrivateMessage();
      targetReady = false;
      $('target').textContent = t('tabDisconnected');
      $('target').dataset.state = 'idle';
      if (client) client.leave().catch(() => { client.stop(); });
      message = t('tabLost');
      render();
    });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('target_unavailable')), 3000);
      current.onMessage.addListener(msg => {
        if (port !== current) return;
        if (msg.type === 'ready') { clearTimeout(timer); resolve(); }
        if (msg.type === 'rejected') { clearTimeout(timer); reject(new Error(msg.code)); }
        if (msg.type === 'action') $('action').textContent = msg.accepted ?
          t('commandReceived') + (labels[msg.action] || msg.action) : t('commandFailed');
      });
      current.onDisconnect.addListener(() => { clearTimeout(timer); reject(new Error('target_unavailable')); });
    });
    if (port !== current) throw new Error('target_unavailable');
  }
  $('dismiss-message').onclick = clearPrivateMessage;
  $('read-message').onclick = readMessage;
  $('stop-speech').onclick = stopSpeech;
  $('speech-enabled').addEventListener('change', () => {
    if (!$('speech-enabled').checked) stopSpeech();
    renderSpeech();
  });
  $('create').onclick = () => run(async () => {
    try {
      await target();
      client = new SessionClient({
        url: $('endpoint').value.trim(),
        onState: state => render(state),
        onCommand: msg => {
          if (!port || ending || locallyPaused || view.session?.paused || !Object.hasOwn(labels, msg.action) ||
              !localGrants.get(msg.memberId)?.includes(msg.action) ||
              !view.session?.members.some(m => m.id === msg.memberId && m.role === 'guest' && m.connected &&
                m.capabilities.includes(msg.action))) return;
          if (msg.action === 'message') {
            if (typeof msg.text !== 'string' || !msg.text.trim() || msg.text.length > 240 ||
                /[\x00-\x1f\x7f-\x9f]/.test(msg.text)) return;
            clearPrivateMessage();
            lastMessageMember = msg.memberId;
            $('message-from').textContent = t('guestPrefix') + msg.memberId.slice(0, 8);
            $('private-message').textContent = msg.text;
            $('private-message-panel').hidden = false;
            renderSpeech();
            return;
          }
          try { port.postMessage({ type: 'command', action: msg.action }); }
          catch { client.stop('target_unavailable'); }
        },
      });
      await client.start('create');
    } catch (error) {
      closePort();
      throw error;
    }
  });
  $('leave').onclick = async () => {
    if (ending || !view.session) return;
    ending = true;
    locallyPaused = true;
    closePort();
    clearInvite();
    render();
    try { await client.leave(); }
    catch (error) { message = errorText(error.message); }
    finally { ending = false; render(); }
  };
  $('invite').onclick = () => run(async () => {
    clearInvite();
    const result = await client.request('invite');
    if (ending || view.state !== 'active' || result.expiresAt <= Date.now()) return;
    $('token').value = result.token;
    $('invitation').hidden = false;
    $('expiry').textContent = t('validUntil') + new Date(result.expiresAt).toLocaleTimeString(language);
    expiryTimer = setTimeout(clearInvite, Math.max(0, result.expiresAt - Date.now()));
  });
  $('copy').onclick = () => run(async () => {
    await navigator.clipboard.writeText($('token').value);
    message = t('copied');
  });
  $('reveal').onclick = () => {
    const hidden = $('token').type === 'password';
    $('token').type = hidden ? 'text' : 'password';
    $('reveal').textContent = hidden ? t('hide') : t('show');
  };
  $('pause').onclick = async () => {
    if (pauseBusy || ending || !view.session) return;
    const paused = !view.session.paused;
    locallyPaused = true;
    if (view.state !== 'active') { render(); return; }
    pauseBusy = true;
    message = '';
    render();
    try {
      await client.request('pause', { paused });
      if (!ending && view.state === 'active') locallyPaused = paused;
    } catch (error) {
      message = errorText(error.message);
    } finally { pauseBusy = false; render(); }
  };
  const guideKey = 'v2GuideDismissed';
  function setGuideBusy(value) {
    $('dismiss-guide').disabled = value;
    $('show-guide').disabled = value;
  }
  async function loadGuide() {
    setGuideBusy(true);
    try {
      const settings = await chrome.storage.local.get(guideKey);
      $('guide').hidden = settings[guideKey] === true;
    } catch {
      $('guide').hidden = false;
      $('guide-feedback').textContent = t('guideRead');
    } finally {
      setGuideBusy(false);
    }
  }
  async function setGuideDismissed(dismissed) {
    setGuideBusy(true);
    $('guide').hidden = dismissed;
    $('guide-feedback').textContent = '';
    try {
      await chrome.storage.local.set({ [guideKey]: dismissed });
    } catch {
      $('guide-feedback').textContent = t('guideWrite');
    } finally {
      setGuideBusy(false);
    }
  }
  $('dismiss-guide').onclick = () => setGuideDismissed(true);
  $('show-guide').onclick = () => setGuideDismissed(false);
  loadGuide();
  window.addEventListener('pagehide', () => { resetSpotify(); clearPrivateMessage(); closePort(); client?.stop(); });
  clearPrivateMessage();
  render();
  verifyTarget().then(() => {
    targetReady = true;
    $('target').textContent = t('tabSelected');
    $('target').dataset.state = 'active';
    render();
  }).catch(error => {
    $('target').textContent = t('tabUnavailable');
    message = errorText(error.message);
    render();
  });
})();
