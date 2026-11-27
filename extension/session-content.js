(() => {
  const visible = element => {
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && !element.disabled && element.getAttribute('aria-disabled') !== 'true';
  };
  const text = element => (element.innerText || element.textContent || '').trim();
  const matchButtons = () => Array.from(document.querySelectorAll('button[data-sentry-element="MatchButtonContainer"]')).filter(visible);
  const buttons = () => Array.from(document.querySelectorAll('button')).filter(visible);
  function matchAction(label, image, excluded = '') {
    const matches = value => value.includes(label) && (!excluded || !value.includes(excluded));
    return matchButtons().find(button => matches(text(button.querySelector('[data-sentry-element="MatchButtonTitle"]') || button)) ||
      (image && button.querySelector('img[src*="' + image + '"]'))) ||
      buttons().find(button => matches(text(button)));
  }
  const actions = {
    next: () => matchAction('Next Video Chat', 'icArrowRight'),
    stop: () => matchAction('End Video Chat', null, 'Next Video Chat') ||
      matchButtons().find(button => text(button.querySelector('div[data-sentry-element="MatchButton"] span') || button).toLowerCase() === 'esc'),
    start: () => {
      if (matchAction('Next Video Chat', 'icArrowRight') || matchAction('End Video Chat', null, 'Next Video Chat')) return null;
      const button = document.querySelector('button[data-sentry-component="MatchStartButton"]');
      return button && visible(button) ? button : matchAction('Lancer un chat vidéo', 'icVideo-white');
    },
  };
  let lastAction = null, lastActionAt = -Infinity;
  function triggerAction(action) {
    const now = performance.now();
    if (action === lastAction && now - lastActionAt < 1500) return false;
    const button = actions[action]();
    if (!button) return false;
    button.click();
    lastAction = action;
    lastActionAt = now;
    return true;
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
            if (v2Port !== port || epoch !== audioEpoch) return;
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
      if (v2Port !== port || !Object.hasOwn(actions, msg.action)) return;
      const action = msg.action;
      const accepted = triggerAction(action);
      port.postMessage({ type: 'action', action, accepted });
    });
    port.postMessage({ type: 'ready' });
  });

})();
