(async () => {
  const language = await SessionLanguage.load();
  const t = key => SessionLanguage.text(language, key);
  SessionLanguage.apply(language);
  const $ = id => document.getElementById(id);
  const tabId = Number(new URLSearchParams(location.search).get('tab'));
  const labels = { next: t('next'), start: t('start'), stop: t('quit'), message: t('allowMessage'), spotify_request: t('spotifyAllowRequests') };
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
  let spotifyAnnounced = false, spotifyDecisionBusy = false;
  const spotifyPending = new Map();
  const spotifyLabels = { previous: 'spotifyPrevious', play: 'spotifyPlay', pause: 'spotifyPause', next: 'spotifyNext', track: 'spotifyTrack' };
  let displayedTrackRequest = null;
  function sessionAvailable() {
    return !!port && view.state === 'active' && !ending && !locallyPaused && !view.session?.paused;
  }
  let overlayWanted = false, overlayCreating = false, overlayStopping = false, overlayCueBusy = false;
  let overlayRevision = 0, overlayLink = '', overlayTimer = null;
  function overlayEndpoint() {
    try {
      const url = new URL($('endpoint').value.trim());
      if (url.protocol !== 'ws:' || !['127.0.0.1', 'localhost'].includes(url.hostname) || url.pathname !== '/v2') return null;
      return 'http://' + url.host + '/v2/overlay';
    } catch { return null; }
  }
  function clearOverlayLink() {
    clearTimeout(overlayTimer);
    overlayTimer = null;
    overlayLink = '';
  }
  function disableOverlay() {
    if (!overlayWanted) return;
    const revision = ++overlayRevision;
    const current = client;
    overlayWanted = overlayCreating = overlayCueBusy = false;
    clearOverlayLink();
    $('overlay-feedback').textContent = '';
    overlayStopping = false;
    if (view.state !== 'active' || !current) return;
    overlayStopping = true;
    current.request('overlay_stop').catch(() => {
      if (current === client && view.state === 'active') current.stop('disconnected');
    }).finally(() => {
      if (revision === overlayRevision) {
        overlayStopping = false;
        renderOverlay();
      }
    });
  }
  function renderOverlay() {
    const available = sessionAvailable() && !!overlayEndpoint();
    if (!available) disableOverlay();
    if (overlayWanted && !overlayCreating && !view.session?.overlayEnabled) {
      overlayWanted = false;
      clearOverlayLink();
      $('overlay-feedback').textContent = t('overlayEnded');
    }
    if (view.session?.overlayConnected) clearOverlayLink();
    if (!available && view.state !== 'active') overlayStopping = false;
    $('overlay-settings').hidden = !available;
    $('overlay-enable').disabled = overlayWanted || overlayStopping;
    $('overlay-active').hidden = !overlayWanted && !overlayStopping;
    $('overlay-copy').hidden = !overlayLink;
    $('overlay-cue').disabled = !available || !overlayWanted || !view.session?.overlayConnected || overlayCueBusy;
    $('overlay-stop').disabled = overlayStopping;
    $('overlay-feedback').hidden = !$('overlay-feedback').textContent;
    $('overlay-status').textContent = t(overlayStopping ? 'overlayStopping' : overlayCreating ? 'overlayCreating' :
      view.session?.overlayConnected ? 'overlayConnected' : 'overlayWaiting');
  }
  $('overlay-enable').onclick = async () => {
    const endpoint = overlayEndpoint();
    if (!sessionAvailable() || !endpoint || overlayWanted || overlayStopping) return;
    const revision = ++overlayRevision;
    overlayWanted = overlayCreating = true;
    $('overlay-feedback').textContent = '';
    renderOverlay();
    try {
      const result = await client.request('overlay_create');
      if (revision !== overlayRevision || !sessionAvailable()) return;
      if (typeof result.token !== 'string' || !/^[a-f0-9]{64}$/.test(result.token) ||
          !Number.isFinite(result.expiresAt) || result.expiresAt <= Date.now()) {
        disableOverlay();
        $('overlay-feedback').textContent = t('overlayFailed');
        return;
      }
      overlayLink = endpoint + '#' + result.token;
      overlayTimer = setTimeout(() => {
        if (revision !== overlayRevision) return;
        clearOverlayLink();
        renderOverlay();
      }, Math.max(0, Math.min(300000, result.expiresAt - Date.now())));
    } catch {
      if (revision === overlayRevision) {
        disableOverlay();
        $('overlay-feedback').textContent = t('overlayFailed');
      }
    } finally {
      if (revision === overlayRevision) overlayCreating = false;
      renderOverlay();
    }
  };
  $('overlay-copy').onclick = async () => {
    if (!sessionAvailable() || !overlayWanted || !overlayLink) return;
    const revision = overlayRevision;
    try {
      await navigator.clipboard.writeText(overlayLink);
      if (revision === overlayRevision) $('overlay-feedback').textContent = t('overlayCopied');
    } catch {
      if (revision === overlayRevision) $('overlay-feedback').textContent = t('overlayFailed');
    } finally { renderOverlay(); }
  };
  $('overlay-cue').onclick = async () => {
    if (!sessionAvailable() || !overlayWanted || !view.session?.overlayConnected || overlayCueBusy) return;
    const revision = overlayRevision;
    overlayCueBusy = true;
    $('overlay-feedback').textContent = '';
    renderOverlay();
    try {
      await client.request('overlay_cue');
      if (revision === overlayRevision) $('overlay-feedback').textContent = t('overlaySent');
    } catch (error) {
      if (revision === overlayRevision) $('overlay-feedback').textContent = t(error.message === 'overlay_rate' ? 'overlayRate' : 'overlayFailed');
    } finally {
      if (revision === overlayRevision) overlayCueBusy = false;
      renderOverlay();
    }
  };
  $('overlay-stop').onclick = () => { disableOverlay(); renderOverlay(); };
  let audioState = 'idle', audioSequence = 0, audioExpected = 0;
  let audioOutputs = [], audioTimer = null;
  const audioErrors = {
    audio_unsupported: 'audioUnsupported', audio_output: 'audioOutputUnavailable',
    audio_no_media: 'audioNoMedia', audio_restore_failed: 'audioRestoreFailed',
    audio_busy: 'audioFailed', audio_cancelled: 'audioFailed', audio_failed: 'audioFailed',
  };
  function clearAudioSelection() {
    audioOutputs = [];
    $('audio-output').replaceChildren();
    $('audio-output').value = '';
  }
  function forgetAudioRequest() {
    clearTimeout(audioTimer);
    audioTimer = null;
    audioExpected = ++audioSequence;
  }
  function loseAudioPort() {
    forgetAudioRequest();
    clearAudioSelection();
    if (['active', 'routing', 'stopping', 'restore_failed'].includes(audioState)) audioState = 'restore_unknown';
    else if (audioState !== 'restore_unknown') audioState = 'idle';
  }
  function sendAudio(type, payload = {}) {
    forgetAudioRequest();
    const id = audioExpected;
    try {
      port.postMessage({ type, id, ...payload });
      audioTimer = setTimeout(() => {
        if (id !== audioExpected) return;
        forgetAudioRequest();
        if (audioState === 'routing') stopAudio();
        else if (audioState === 'stopping') audioState = 'restore_unknown';
        else {
          audioState = 'idle';
          clearAudioSelection();
          $('audio-feedback').textContent = t('audioFailed');
        }
        renderAudio();
      }, 10000);
    } catch {
      loseAudioPort();
      $('audio-feedback').textContent = t('audioFailed');
      client?.stop('target_unavailable');
    }
  }
  function stopAudio() {
    if (audioState === 'idle' || audioState === 'stopping') return;
    forgetAudioRequest();
    clearAudioSelection();
    $('audio-feedback').textContent = '';
    if (['active', 'routing', 'restore_failed', 'restore_unknown'].includes(audioState)) {
      if (port) {
        audioState = 'stopping';
        sendAudio('audio_stop');
      } else audioState = 'restore_unknown';
    } else audioState = 'idle';
  }
  function renderAudio() {
    if (!sessionAvailable() && !['restore_failed', 'restore_unknown'].includes(audioState)) stopAudio();
    $('audio-settings').hidden = !sessionAvailable();
    $('audio-enable').disabled = audioState !== 'idle';
    const ready = audioState === 'ready';
    $('audio-output').hidden = $('audio-output-label').hidden = $('audio-apply').hidden = !ready;
    $('audio-apply').disabled = !ready || !audioOutputs.some(output => output.id === $('audio-output').value);
    const working = ['listing', 'ready', 'routing', 'active', 'stopping', 'restore_failed', 'restore_unknown'].includes(audioState);
    $('audio-active').hidden = !working;
    $('audio-stop').disabled = audioState === 'stopping' || !port;
    $('audio-status').textContent = t(({ listing: 'audioListing', ready: 'audioChoose', routing: 'audioRouting',
      active: 'audioRouted', stopping: 'audioStopping', restore_failed: 'audioRestoreFailed', restore_unknown: 'audioRestoreUnknown' })[audioState] || 'audioTitle');
  }
  function audioResult(msg) {
    if (msg.id !== audioExpected) return;
    forgetAudioRequest();
    if (msg.code) {
      audioState = ['audio_restore_failed', 'audio_busy'].includes(msg.code) || audioState === 'stopping' ? 'restore_failed' : 'idle';
      clearAudioSelection();
      $('audio-feedback').textContent = t(audioErrors[msg.code] || 'audioFailed');
    } else if (audioState === 'listing' && sessionAvailable()) {
      if (!Array.isArray(msg.outputs) || msg.outputs.length > 32 ||
          msg.outputs.some(output => typeof output?.id !== 'string' || typeof output.label !== 'string')) {
        audioState = 'idle';
        $('audio-feedback').textContent = t('audioFailed');
      } else {
        audioOutputs = msg.outputs;
        $('audio-output').replaceChildren();
        const placeholder = document.createElement('option');
        placeholder.value = '__choose__';
        placeholder.textContent = t('audioChoose');
        $('audio-output').append(placeholder);
        for (const output of audioOutputs) {
          const option = document.createElement('option');
          option.value = output.id;
          option.textContent = output.label || t('audioDefault');
          $('audio-output').append(option);
        }
        $('audio-output').value = '__choose__';
        audioState = 'ready';
        $('audio-feedback').textContent = audioOutputs.length <= 1 ? t('audioDefaultOnly') : '';
      }
    } else if (audioState === 'routing' && sessionAvailable() && Number.isInteger(msg.count) && msg.count > 0) {
      audioState = 'active';
      clearAudioSelection();
    } else if (audioState === 'routing') {
      stopAudio();
    } else if (audioState === 'stopping') {
      audioState = 'idle';
      $('audio-feedback').textContent = t('audioRestored');
    }
    renderAudio();
  }
  $('audio-enable').onclick = () => {
    if (!sessionAvailable() || audioState !== 'idle') return;
    audioState = 'listing';
    $('audio-feedback').textContent = '';
    sendAudio('audio_list');
    renderAudio();
  };
  $('audio-output').addEventListener('change', renderAudio);
  $('audio-apply').onclick = () => {
    if (!sessionAvailable() || audioState !== 'ready' || !audioOutputs.some(output => output.id === $('audio-output').value)) return;
    audioState = 'routing';
    sendAudio('audio_route', { output: $('audio-output').value });
    renderAudio();
  };
  $('audio-stop').onclick = () => { stopAudio(); renderAudio(); };
  function canSpotifyRequest(memberId) {
    return sessionAvailable() && spotify.connected && spotifyAnnounced && view.session?.spotifyReady === true &&
      localGrants.get(memberId)?.includes('spotify_request') &&
      view.session?.members.some(g => g.id === memberId && g.role === 'guest' && g.connected &&
        g.capabilities.includes('spotify_request'));
  }
  function removeSpotifyRequest(memberId) {
    const request = spotifyPending.get(memberId);
    if (request) clearTimeout(request.timer);
    spotifyPending.delete(memberId);
  }
  function renderSpotifyRequests() {
    for (const id of spotifyPending.keys()) {
      if (!canSpotifyRequest(id)) removeSpotifyRequest(id);
    }
    const request = spotifyPending.values().next().value;
    $('spotify-requests').hidden = !request;
    $('spotify-request-description').textContent = request
      ? t('guestPrefix') + request.memberId.slice(0, 8) + ' — ' + t(spotifyLabels[request.operation]) : '';
    const track = request?.operation === 'track' ? request : null;
    if (displayedTrackRequest !== track) {
      displayedTrackRequest = track;
      $('spotify-track-results').replaceChildren();
      $('spotify-track-results').value = '';
      $('spotify-track-feedback').textContent = '';
    }
    $('spotify-track-search-panel').hidden = !track;
    $('spotify-track-query').textContent = track?.query || '';
    $('spotify-track-search').disabled = !track || spotify.busy || spotifyDecisionBusy;
    $('spotify-track-results').hidden = !track?.tracks?.length;
    $('spotify-track-results-label').hidden = !track?.tracks?.length;
    $('spotify-track-results').disabled = spotify.busy || spotifyDecisionBusy;
    const selected = track?.tracks?.find(item => item.uri === $('spotify-track-results').value);
    $('spotify-track-link').hidden = !selected;
    if (selected) $('spotify-track-link').href = 'https://open.spotify.com/track/' + selected.uri.split(':')[2];
    else $('spotify-track-link').removeAttribute('href');
    $('spotify-request-accept').textContent = t(track ? 'spotifyQueue' : 'spotifyRequestAccept');
    $('spotify-request-accept').disabled = !request || spotify.busy || spotifyDecisionBusy || (!!track && !selected);
    $('spotify-request-refuse').disabled = !request || spotifyDecisionBusy;
  }
  function receiveSpotifyRequest(msg) {
    if (!canSpotifyRequest(msg.memberId) || !Object.hasOwn(spotifyLabels, msg.operation) ||
        typeof msg.requestId !== 'string' || !/^[a-f0-9-]{36}$/.test(msg.requestId) ||
        spotifyPending.get(msg.memberId)?.requestId === msg.requestId) return;
    const track = msg.operation === 'track';
    if (track && (typeof msg.query !== 'string' || msg.query.length > 120 || !msg.query.trim() ||
        /[\x00-\x1f\x7f-\x9f]/.test(msg.query))) return;
    // A new relay-issued ID supersedes an expired request even if its local timer has not fired yet.
    removeSpotifyRequest(msg.memberId);
    if (spotifyPending.size >= 8) return;
    const timer = setTimeout(() => {
      removeSpotifyRequest(msg.memberId);
      renderSpotifyRequests();
    }, track ? 90000 : 30000);
    spotifyPending.set(msg.memberId, { memberId: msg.memberId, requestId: msg.requestId, operation: msg.operation,
      query: track ? msg.query.trim() : undefined, timer });
    renderSpotifyRequests();
  }
  function resetSpotify() {
    spotifyRevision++;
    for (const id of spotifyPending.keys()) removeSpotifyRequest(id);
    const announced = spotifyAnnounced;
    spotifyAnnounced = false;
    if (announced && view.state === 'active' && client) {
      const current = client;
      current.request('spotify_ready', { ready: false }).catch(() => {
        // A relay that cannot confirm disablement must not retain a live host.
        if (client === current && view.state === 'active' && !spotifyAnnounced && view.session?.spotifyReady === true) current.stop('disconnected');
      });
    }
    clearTimeout(spotifyTimer);
    spotifyTimer = null;
    spotify.disconnect();
    $('spotify-feedback').textContent = '';
    $('spotify-player-feedback').textContent = '';
  }
  function renderSpotify() {
    const available = sessionAvailable();
    if (!available && (spotify.connected || spotify.busy || spotifyTimer !== null)) resetSpotify();
    $('spotify-settings').hidden = !available;
    $('spotify-player').hidden = !available || !spotify.connected;
    $('spotify-connect').disabled = !available || spotify.busy || spotify.connected;
    $('spotify-client-id').disabled = spotify.busy || spotify.connected;
    $('spotify-disconnect').hidden = !spotify.connected && !spotify.busy;
    for (const action of spotifyActions) $('spotify-' + action).disabled = !available || !spotify.connected || spotify.busy || spotifyDecisionBusy;
    renderSpotifyRequests();
  }
  function spotifyError(error) {
    const code = error?.message;
    return ['spotify_client', 'spotify_permission', 'spotify_expired', 'spotify_forbidden', 'spotify_device', 'spotify_rate'].includes(code)
      ? t(code) : t('spotifyError');
  }
  $('spotify-redirect').value = spotify.redirectUri;
  $('spotify-connect').onclick = async () => {
    if (!sessionAvailable() || spotify.busy || spotify.connected) return;
    const revision = ++spotifyRevision;
    $('spotify-feedback').textContent = '';
    const pending = spotify.connect($('spotify-client-id').value.trim());
    renderSpotify();
    try {
      await pending;
      if (revision !== spotifyRevision || !sessionAvailable()) return;
      $('spotify-feedback').textContent = t('spotifyConnected');
      // Token lifetime is capped at an hour; reauthorization is intentional.
      spotifyTimer = setTimeout(() => {
        if (revision !== spotifyRevision) return;
        resetSpotify();
        $('spotify-feedback').textContent = t('spotify_expired');
        render();
      }, Math.max(0, spotify.expiresAt - Date.now()));
      spotifyAnnounced = true;
      try { await client.request('spotify_ready', { ready: true }); }
      catch {
        if (revision === spotifyRevision) $('spotify-feedback').textContent = t('spotifyRequestUnavailable');
      }
    } catch (error) {
      if (revision === spotifyRevision) $('spotify-feedback').textContent = spotifyError(error);
    } finally { render(); }
  };
  $('spotify-disconnect').onclick = () => { resetSpotify(); render(); };
  async function playSpotify(action, uri) {
    if (!sessionAvailable() || !spotify.connected || spotify.busy) return;
    const revision = spotifyRevision;
    $('spotify-player-feedback').textContent = '';
    const pending = action === 'track' ? spotify.queueTrack(uri) : spotify.command(action);
    renderSpotify();
    try {
      await pending;
      if (revision === spotifyRevision) $('spotify-player-feedback').textContent = t(action === 'track' ? 'spotifyQueued' : 'spotifySent');
    } catch (error) {
      if (revision === spotifyRevision) {
        const feedback = spotifyError(error);
        if (spotify.connected) $('spotify-player-feedback').textContent = feedback;
        else { resetSpotify(); $('spotify-feedback').textContent = feedback; }
      }
    } finally { render(); }
  }
  for (const action of spotifyActions) {
    $('spotify-' + action).onclick = () => {
      if (!spotifyDecisionBusy) return playSpotify(action);
    };
  }
  $('spotify-track-results').addEventListener('change', renderSpotifyRequests);
  $('spotify-track-search').onclick = async () => {
    const request = spotifyPending.values().next().value;
    if (request?.operation !== 'track' || spotify.busy || spotifyDecisionBusy || !canSpotifyRequest(request.memberId)) return;
    const revision = spotifyRevision;
    request.tracks = [];
    $('spotify-track-results').replaceChildren();
    $('spotify-track-results').value = '';
    $('spotify-track-feedback').textContent = '';
    const pending = spotify.searchTracks(request.query);
    renderSpotify();
    try {
      const tracks = await pending;
      if (revision !== spotifyRevision || spotifyPending.values().next().value !== request || !canSpotifyRequest(request.memberId)) return;
      request.tracks = tracks;
      const placeholder = document.createElement('option');
      placeholder.value = '';
      placeholder.textContent = t('spotifySelectTrack');
      $('spotify-track-results').append(placeholder);
      for (const item of tracks) {
        const option = document.createElement('option');
        option.value = item.uri;
        option.textContent = item.name + ' — ' + item.artists;
        $('spotify-track-results').append(option);
      }
      $('spotify-track-results').value = '';
      $('spotify-track-feedback').textContent = tracks.length ? '' : t('spotifyNoTracks');
    } catch (error) {
      if (revision !== spotifyRevision) return;
      if (!spotify.connected) { resetSpotify(); $('spotify-feedback').textContent = spotifyError(error); }
      else if (spotifyPending.values().next().value === request) $('spotify-track-feedback').textContent = spotifyError(error);
    } finally { render(); }
  };
  async function decideSpotify(accept) {
    const request = spotifyPending.values().next().value;
    if (!request || spotifyDecisionBusy || (accept && spotify.busy) || !canSpotifyRequest(request.memberId)) return;
    const selected = request.operation === 'track' ? request.tracks?.find(item => item.uri === $('spotify-track-results').value) : null;
    if (accept && request.operation === 'track' && !selected) return;
    const revision = spotifyRevision;
    spotifyDecisionBusy = true;
    removeSpotifyRequest(request.memberId);
    renderSpotify();
    try {
      const result = await client.request('spotify_decide', {
        memberId: request.memberId, requestId: request.requestId, accept,
      });
      if (accept && revision === spotifyRevision && canSpotifyRequest(request.memberId) &&
          result.operation === request.operation) await playSpotify(request.operation, selected?.uri);
    } catch {
      if (revision === spotifyRevision) $('spotify-player-feedback').textContent = t('spotifyRequestGone');
    } finally {
      spotifyDecisionBusy = false;
      render();
    }
  }
  $('spotify-request-accept').onclick = () => decideSpotify(true);
  $('spotify-request-refuse').onclick = () => decideSpotify(false);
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
    loseAudioPort();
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
      return { key, checkbox, label };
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
      for (const { key, checkbox, label } of entry.checks) {
        checkbox.checked = (localGrants.get(guest.id) || []).includes(key) && guest.capabilities.includes(key);
        label.hidden = key === 'spotify_request' && !spotify.connected && !guest.capabilities.includes(key);
        checkbox.disabled = busy || !active || ending || (key === 'spotify_request' && !checkbox.checked &&
          (!sessionAvailable() || !spotify.connected || !view.session?.spotifyReady));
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
    $('speech-enabled').disabled = !sessionAvailable();
    if (!sessionAvailable()) $('speech-enabled').checked = false;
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
    renderSpotify();
    renderAudio();
    renderOverlay();
    renderGuests(active);
    renderSpeech();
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
  }
  async function target() {
    await verifyTarget();
    const current = chrome.tabs.connect(tabId, { name: 'azar-v2-host', frameId: 0 });
    port = current;
    current.onDisconnect.addListener(() => {
      if (port !== current) return;
      port = null;
      loseAudioPort();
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
        if (msg.type === 'audio_result') audioResult(msg);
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
          if (!sessionAvailable() || !Object.hasOwn(labels, msg.action) ||
              !localGrants.get(msg.memberId)?.includes(msg.action) ||
              !view.session?.members.some(m => m.id === msg.memberId && m.role === 'guest' && m.connected &&
                m.capabilities.includes(msg.action))) return;
          if (msg.action === 'spotify_request') {
            receiveSpotifyRequest(msg);
            return;
          }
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
  window.addEventListener('pagehide', () => { disableOverlay(); resetSpotify(); clearPrivateMessage(); closePort(); client?.stop(); });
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
