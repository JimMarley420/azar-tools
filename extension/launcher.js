(() => {
  const status = document.getElementById('target-status');
  const open = document.getElementById('open-session');
  let targetId = null;
  async function initialize() {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const url = new URL(tab?.url || 'about:blank');
      if (!tab?.id || url.protocol !== 'https:' ||
          !(url.hostname === 'azarlive.com' || url.hostname.endsWith('.azarlive.com'))) {
        status.textContent = 'Ouvrez un onglet Azar, puis revenez ici.';
        return;
      }
      if ((await chrome.storage.local.get('connected')).connected) {
        status.textContent = 'Déconnectez le mode historique avant de continuer.';
        return;
      }
      targetId = tab.id;
      status.textContent = 'Onglet Azar sélectionné.';
      open.disabled = false;
    } catch {
      status.textContent = 'Impossible de vérifier cet onglet.';
    }
  }
  open.addEventListener('click', async () => {
    if (targetId === null) return;
    open.disabled = true;
    try {
      await chrome.tabs.create({ url: chrome.runtime.getURL('session-host.html') + '?tab=' + targetId });
      window.close();
    } catch {
      status.textContent = 'Impossible d’ouvrir la session. Réessayez.';
      open.disabled = false;
    }
  });
  initialize();
})();
