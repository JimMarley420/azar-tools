(() => {
  const $ = id => document.getElementById(id);
  const tabId = Number(new URLSearchParams(location.search).get('tab'));
  const labels = { next: 'Conversation suivante', start: 'Démarrer', stop: 'Quitter' };
  let client = null;
  let port = null;
  let busy = false;
  let expiryTimer = null;
  let view = { state: 'idle', session: null };
  let message = '';
  const errors = {
    invalid_endpoint: 'Adresse de serveur invalide.',
    disconnected: 'Connexion perdue.',
    resume_expired: 'La session a expiré. Créez une nouvelle session.',
    connection_failed: 'Serveur injoignable.',
    capacity: 'La limite de la session est atteinte.',
    session_closed: 'Session terminée.',
    revoked: 'Accès révoqué.',
    legacy_active: 'Désactivez le mode historique avant de créer une session.',
    target_unavailable: 'Ouvrez cette page depuis un onglet Azar.',
  };

  function errorText(code) { return errors[code] || 'Action impossible (' + code + ').'; }
  function clearInvite() {
    clearTimeout(expiryTimer);
    $('token').value = '';
    $('copy').disabled = true;
    $('expiry').textContent = '';
  }
  function closePort() {
    const current = port;
    port = null;
    current?.disconnect();
  }
  function render(next = view) {
    view = next;
    const active = view.state === 'active';
    $('status').textContent = message || (view.error ? errorText(view.error) :
      ({ idle: 'Hors ligne', connecting: 'Connexion…', active: 'Session active', reconnecting: 'Reconnexion…' })[view.state]);
    $('create').disabled = busy || view.state !== 'idle';
    $('endpoint').disabled = view.state !== 'idle';
    $('leave').disabled = busy || view.state === 'idle';
    $('controls').hidden = !view.session;
    $('invite').disabled = busy || !active;
    $('pause').disabled = busy || !active;
    $('copy').disabled = !active || !$('token').value;
    if (view.state === 'idle') {
      clearInvite();
      closePort();
    }
    $('members').replaceChildren();
    if (!view.session) return;
    $('pause').textContent = view.session.paused ? 'Réactiver le contrôle' : 'Suspendre le contrôle';
    const guests = view.session.members.filter(x => x.role === 'guest');
    if (!guests.length) $('members').textContent = 'Aucun invité.';
    for (const guest of guests) {
      const row = document.createElement('article');
      const name = document.createElement('strong');
      name.textContent = 'Invité ' + guest.id.slice(0, 8) + (guest.connected ? '' : ' — hors ligne');
      row.append(name);
      const checks = Object.entries(labels).map(([key, text]) => {
        const label = document.createElement('label');
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = guest.capabilities.includes(key);
        checkbox.disabled = busy || !active;
        label.append(checkbox, ' ' + text);
        row.append(label);
        return { key, checkbox };
      });
      const apply = document.createElement('button');
      apply.textContent = 'Appliquer';
      apply.disabled = busy || !active;
      apply.onclick = () => run(() => client.request('permissions', {
        memberId: guest.id, capabilities: checks.filter(c => c.checkbox.checked).map(c => c.key),
      }));
      const revoke = document.createElement('button');
      revoke.textContent = 'Exclure';
      revoke.disabled = busy || !active;
      revoke.onclick = () => run(() => client.request('revoke', { memberId: guest.id }));
      row.append(apply, revoke);
      $('members').append(row);
    }
  }
  async function run(fn) {
    if (busy) return;
    busy = true;
    message = '';
    render();
    try { await fn(); }
    catch (error) { message = errorText(error.message); }
    finally { busy = false; render(); }
  }
  async function target() {
    if (!Number.isInteger(tabId) || tabId <= 0) throw new Error('target_unavailable');
    const tab = await chrome.tabs.get(tabId);
    const url = new URL(tab.url);
    if (url.protocol !== 'https:' || !(url.hostname === 'azarlive.com' || url.hostname.endsWith('.azarlive.com'))) {
      throw new Error('target_unavailable');
    }
    if ((await chrome.storage.local.get('connected')).connected) throw new Error('legacy_active');
    const current = chrome.tabs.connect(tabId, { name: 'azar-v2-host', frameId: 0 });
    port = current;
    current.onDisconnect.addListener(() => {
      if (port !== current) return;
      port = null;
      if (client) client.leave().catch(() => {});
      message = 'Onglet Azar déconnecté. Créez une nouvelle session.';
      render();
    });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('target_unavailable')), 3000);
      current.onMessage.addListener(msg => {
        if (msg.type === 'ready') { clearTimeout(timer); resolve(); }
        if (msg.type === 'rejected') { clearTimeout(timer); reject(new Error(msg.code)); }
        if (msg.type === 'action') $('action').textContent = msg.accepted ?
          'Commande reçue par l’onglet : ' + (labels[msg.action] || msg.action) :
          'Commande non exécutée.';
      });
      current.onDisconnect.addListener(() => { clearTimeout(timer); reject(new Error('target_unavailable')); });
    });
  }

  $('create').onclick = () => run(async () => {
    try {
      await target();
      client = new SessionClient({
        url: $('endpoint').value.trim(),
        onState: state => render(state),
        onCommand: msg => {
          if (port && Object.hasOwn(labels, msg.action)) port.postMessage({ type: 'command', action: msg.action });
        },
      });
      await client.start('create');
    } catch (error) {
      closePort();
      throw error;
    }
  });
  $('leave').onclick = () => run(() => client.leave());
  $('invite').onclick = () => run(async () => {
    clearInvite();
    const result = await client.request('invite');
    $('token').value = result.token;
    $('expiry').textContent = 'Valable jusqu’à ' + new Date(result.expiresAt).toLocaleTimeString();
    expiryTimer = setTimeout(clearInvite, Math.max(0, result.expiresAt - Date.now()));
  });
  $('copy').onclick = () => run(() => navigator.clipboard.writeText($('token').value));
  $('pause').onclick = () => run(() => client.request('pause', { paused: !view.session.paused }));
  window.addEventListener('pagehide', () => { closePort(); client?.stop(); });
  render();
})();
