(() => {
  const cue = document.getElementById('cue');
  const token = location.hash.slice(1);
  if (!/^[a-f0-9]{64}$/.test(token)) return;
  // The pairing credential is single-use; never send it in an HTTP URL.
  history.replaceState(null, '', location.pathname);
  const socket = new WebSocket('ws://' + location.host + '/v2/overlay');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let timer = null, ready = false, lastCue = -Infinity;
  function clear() {
    clearTimeout(timer);
    timer = null;
    cue.hidden = true;
  }
  socket.addEventListener('open', () => socket.send(JSON.stringify({ type: 'attach', token })));
  socket.addEventListener('message', event => {
    let msg;
    try { msg = JSON.parse(event.data); } catch { clear(); socket.close(); return; }
    if (msg?.type === 'ready') ready = true;
    else if (msg?.type === 'clear') { ready = false; clear(); }
    else if (msg?.type === 'cue' && ready && !reduced.matches && performance.now() - lastCue >= 10000) {
      lastCue = performance.now();
      cue.hidden = false;
      timer = setTimeout(clear, 2000);
    }
  });
  socket.addEventListener('close', () => { ready = false; clear(); });
  socket.addEventListener('error', () => { ready = false; clear(); });
  reduced.addEventListener('change', clear);
  window.addEventListener('pagehide', () => { ready = false; clear(); socket.close(); });
})();
