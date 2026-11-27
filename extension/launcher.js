(async () => {
  const language = await SessionLanguage.load();
  const t = key => SessionLanguage.text(language, key);
  SessionLanguage.apply(language);
  const status = document.getElementById('target-status');
  const open = document.getElementById('open-session');
  let targetId = null;
  async function initialize() {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const url = new URL(tab?.url || 'about:blank');
      if (!tab?.id || url.protocol !== 'https:' ||
          !(url.hostname === 'azarlive.com' || url.hostname.endsWith('.azarlive.com'))) {
        status.textContent = t('openAzar');
        return;
      }
      if ((await chrome.storage.local.get('connected')).connected) {
        status.textContent = t('disconnectLegacy');
        return;
      }
      targetId = tab.id;
      status.textContent = t('tabSelectedDot');
      open.disabled = false;
    } catch {
      status.textContent = t('tabCheckError');
    }
  }
  open.addEventListener('click', async () => {
    if (targetId === null) return;
    open.disabled = true;
    try {
      await chrome.tabs.create({ url: chrome.runtime.getURL('session-host.html') + '?tab=' + targetId });
      window.close();
    } catch {
      status.textContent = t('openSessionError');
      open.disabled = false;
    }
  });
  const languageSelect = document.getElementById('language');
  languageSelect.value = language;
  languageSelect.disabled = false;
  languageSelect.addEventListener('change', async () => {
    languageSelect.disabled = true;
    try {
      await chrome.storage.local.set({ v2Language: SessionLanguage.normalize(languageSelect.value) });
      location.reload();
    } catch {
      languageSelect.value = language;
      languageSelect.disabled = false;
      document.getElementById('language-feedback').textContent = t('languageSaveError');
    }
  });
  initialize();
})();
