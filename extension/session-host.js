(() => {
  const $ = id => document.getElementById(id);
  const tabId = Number(new URLSearchParams(location.search).get('tab'));
  const labels = { next: 'Conversation suivante', start: 'Démarrer', stop: 'Quitter' };
  let client = null, port = null, expiryTimer = null;
  let busy = false, pauseBusy = false, ending = false, targetReady = false, locallyPaused = false;
  let view = { state: 'idle', session: null };
  let message = '';
  const localGrants = new Map();
  const rows = new Map();
  const errors = {
    invalid_endpoint: 'Adresse de serveur invalide.',
    disconnected: 'Connexion perdue.',
    resume_expired: 'La session a expiré. Créez une nouvelle session.',
    connection_failed: 'Serveur injoignable.',
    connect_timeout: 'Le serveur ne répond pas.',
    request_timeout: 'Le serveur n’a pas confirmé l’action.',
    capacity: 'La limite de la session est atteinte.',
    session_closed: 'Session terminée.',
    revoked: 'Accès révoqué.',
    legacy_active: 'Déconnectez le mode historique avant de créer une session.',
    target_unavailable: 'Ouvrez cette page depuis un onglet Azar.',
  };
  function errorText(code) { return errors[code] || 'Action impossible. Réessayez.'; }
  function clearInvite() {
    clearTimeout(expiryTimer);
    $('token').value = '';
    $('token').type = 'password';
    $('reveal').textContent = 'Afficher';
    $('copy').disabled = true;
    $('expiry').textContent = '';
    $('invitation').hidden = true;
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
    revoke.textContent = 'Exclure de la session';
    revoke.addEventListener('click', () => run(async () => {
      localGrants.delete(id);
      await client.request('revoke', { memberId: id });
    }));
    row.append(permissions, revoke);
    $('members').append(row);
    return { row, name, state, checks, revoke };
  }
  function renderGuests(active) {
    const guests = view.session?.members.filter(x => x.role === 'guest') || [];
    $('empty-guests').hidden = guests.length > 0;
    $('guest-count').textContent = String(guests.filter(x => x.connected).length) + ' en ligne';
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
      entry.name.textContent = 'Invité ' + guest.id.slice(0, 8);
      entry.state.textContent = guest.connected ? 'Connecté' : 'Hors ligne';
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
    $('status').textContent = ({ idle: 'Hors ligne', connecting: 'Connexion…', active: 'Session active',
      reconnecting: 'Reconnexion…', paused: 'Contrôle suspendu', ending: 'Fermeture…' })[status];
    $('feedback').textContent = message || (view.error ? errorText(view.error) : '');
    $('session-description').textContent = ending ? 'Le contrôle local est arrêté.' :
      view.state === 'reconnecting' ? 'Les commandes ne sont pas transmises pendant la reconnexion.' :
      hasSession ? 'Gardez cette page ouverte. Vous pouvez arrêter le contrôle à tout moment.' :
      'Créez une session pour inviter vos proches. Gardez cette page ouverte.';
    $('create').hidden = hasSession;
    $('create').disabled = busy || !idle || !targetReady || ending;
    $('endpoint').disabled = busy || !idle || ending;
    $('leave').hidden = !hasSession;
    $('leave').disabled = ending;
    $('pause').hidden = !hasSession;
    $('pause').disabled = pauseBusy || ending || (!active && locallyPaused);
    $('pause').textContent = paused ? (view.session?.paused ? 'Réactiver le contrôle' : 'Confirmer la suspension') : 'Suspendre le contrôle';
    $('controls').hidden = !hasSession;
    $('invite').disabled = busy || !active || ending;
    $('copy').disabled = busy || !active || ending || !$('token').value;
    $('reveal').disabled = !active || ending;
    if (idle) {
      clearInvite();
      localGrants.clear();
      locallyPaused = false;
      closePort();
      $('action').textContent = '';
    } else if (!active) {
      clearInvite();
    }
    renderGuests(active);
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
      targetReady = false;
      $('target').textContent = 'Onglet déconnecté';
      $('target').dataset.state = 'idle';
      if (client) client.leave().catch(() => { client.stop(); });
      message = 'Onglet Azar déconnecté. Rouvrez la session depuis l’extension.';
      render();
    });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('target_unavailable')), 3000);
      current.onMessage.addListener(msg => {
        if (port !== current) return;
        if (msg.type === 'ready') { clearTimeout(timer); resolve(); }
        if (msg.type === 'rejected') { clearTimeout(timer); reject(new Error(msg.code)); }
        if (msg.type === 'action') $('action').textContent = msg.accepted ?
          'Commande reçue par l’onglet : ' + (labels[msg.action] || msg.action) : 'Commande non exécutée.';
      });
      current.onDisconnect.addListener(() => { clearTimeout(timer); reject(new Error('target_unavailable')); });
    });
    if (port !== current) throw new Error('target_unavailable');
  }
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
    $('expiry').textContent = 'Valable jusqu’à ' + new Date(result.expiresAt).toLocaleTimeString();
    expiryTimer = setTimeout(clearInvite, Math.max(0, result.expiresAt - Date.now()));
  });
  $('copy').onclick = () => run(async () => {
    await navigator.clipboard.writeText($('token').value);
    message = 'Code copié.';
  });
  $('reveal').onclick = () => {
    const hidden = $('token').type === 'password';
    $('token').type = hidden ? 'text' : 'password';
    $('reveal').textContent = hidden ? 'Masquer' : 'Afficher';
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
      $('guide-feedback').textContent = 'Impossible de lire les préférences.';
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
      $('guide-feedback').textContent = 'Impossible d’enregistrer cette préférence.';
    } finally {
      setGuideBusy(false);
    }
  }
  $('dismiss-guide').onclick = () => setGuideDismissed(true);
  $('show-guide').onclick = () => setGuideDismissed(false);
  loadGuide();
  window.addEventListener('pagehide', () => { closePort(); client?.stop(); });
  render();
  verifyTarget().then(() => {
    targetReady = true;
    $('target').textContent = 'Onglet Azar sélectionné';
    $('target').dataset.state = 'active';
    render();
  }).catch(error => {
    $('target').textContent = 'Onglet indisponible';
    message = errorText(error.message);
    render();
  });
})();
