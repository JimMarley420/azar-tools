const $ = (id) => document.getElementById(id);
const devicesEl = $('devices');
const btnRefresh = $('refresh');
const btnNative = $('native');
const statusEl = $('status');
const btnDefault = $('useDefault');
const actBtn = $('actBtn');
const actState = $('actState');
const actHint = $('actHint');
const actCard = $('actCard');
const lastTts = $('lastTts');

let current = null;        // sortie sélectionnée ({ deviceId, label })
let actx = null;           // AudioContext, créé/résumé par l'activation unique
let activated = false;
let currentSrc = null;     // source en cours de lecture
let pending = null;        // TTS décodé en attente d'activation {text, lang, decoded}
let sinkEl = null;         // <audio> routé vers la sortie spécifique (setSinkId)
let lastDevId = null;      // deviceId de la sortie en cours (détecte le changement)

// --- Connexion au service worker ------------------------------------------
let port = null;
function connectPort() {
  try { port = chrome.runtime.connect({ name: 'tts-player' }); } catch { port = null; }
  if (!port) return;
  port.onMessage.addListener(onPortMessage);
  port.onDisconnect.addListener(() => {
    port = null;
    // Le SW a pu redémarrer : on reconnectera au prochain TTS.
  });
}
connectPort();

function onPortMessage(msg) {
  if (msg && msg.type === 'tts-audio') {
    receiveTts(msg);
  }
}

function sendPlayer() {
  if (!port) connectPort();
  return port;
}

// --- Réception d'un TTS ----------------------------------------------------
async function receiveTts(msg) {
  const text = String(msg.text || '');
  const ab = b64ToArrayBuffer(msg.b64);
  if (!ab) { hint('Message TTS sans audio recevable.'); return; }
  if (!actx) {
    // La page reçoit avant toute activation : on crée le contexte (suspended
    // jusqu'au geste) pour pouvoir au moins décoder.
    const AC = window.AudioContext || window.webkitAudioContext;
    if (AC) { try { actx = new AC(); } catch { actx = null; } }
  }
  if (!actx) { hint('Audio non pris en charge par ce navigateur.'); return; }
  try {
    const decoded = await actx.decodeAudioData(ab.slice(0));
    playTts(text, msg.lang, decoded);
  } catch (e) {
    hint('Échec du décodage TTS : ' + (e && e.message || e));
  }
}

function b64ToArrayBuffer(b64) {
  if (!b64 || typeof b64 !== 'string') return null;
  try {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes.buffer;
  } catch (e) {
    return null;
  }
}

function playTts(text, lang, decoded) {
  lastTts.textContent = 'Dernier TTS : ' + text;
  if (!activated || !actx || actx.state !== 'running') {
    pending = { text, lang, decoded };
    if (activated) actx.resume().catch(() => {});
    hint('En attente : clique une fois sur « Activer le son » pour entendre la voix.');
    return;
  }
  const ctx = actx;
  const target = outputTarget();
  const src = ctx.createBufferSource();
  src.buffer = decoded;
  src.connect(target);
  src.onended = () => { if (currentSrc === src) currentSrc = null; };
  try {
    if (currentSrc) { try { currentSrc.stop(); } catch {} }
    src.start(0);
    currentSrc = src;
  } catch (e) {
    hint('Impossible de jouer le TTS : ' + (e && e.message || e));
  }
}

function outputTarget() {
  if (!actx) return null;
  const devId = (current && current.deviceId) || null;
  if (!devId) return actx.destination;
  if (lastDevId === devId && sinkEl) return (sinkDest || actx.destination);
  lastDevId = devId;
  sinkEl = new Audio();
  sinkDest = actx.createMediaStreamDestination();
  sinkEl.srcObject = sinkDest.stream;
  sinkEl.setSinkId(devId).then(() => sinkEl.play()).catch(() => {});
  return sinkDest;
}
let sinkDest = null;

// --- Activation unique (geste utilisateur) ---------------------------------
async function activate() {
  if (activated) return;
  if (!actx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (AC) { try { actx = new AC(); } catch { actx = null; } }
  }
  if (!actx) { actHint.textContent = 'Web Audio non disponible dans ce navigateur.'; return; }
  try { await actx.resume(); } catch {}
  // Petit buffer silencieux : initialise réellement le pipeline audio une fois
  // débloqué, sinon certains navigateurs gardent le contexte « à vide ».
  try {
    const buf = actx.createBuffer(1, 1, actx.sampleRate);
    const s = actx.createBufferSource();
    s.buffer = buf;
    s.connect(actx.destination);
    s.start();
  } catch {}
  if (actx.state === 'running') {
    activated = true;
    actCard.classList.add('on');
    actBtn.classList.add('armed');
    actBtn.textContent = 'Son actif — tu peux laisser cet onglet en arrière-plan';
    actState.textContent = 'actif';
    actHint.textContent = 'C\'est bon : les messages des skippers seront énoncés automatiquement, même si tu es sur un autre onglet.';
    if (pending) { const p = pending; pending = null; playTts(p.text, p.lang, p.decoded); }
    return;
  }
  actState.textContent = 'bloqué';
  actHint.textContent = 'Le navigateur a refusé l\'audio. Clique encore une fois pour réessayer.';
}

actBtn.addEventListener('click', activate);

function hint(msg) {
  actHint.textContent = msg;
}

// --- Sélection de la sortie audio -----------------------------------------
function readStored() {
  chrome.storage.local.get(['audioOutput'], (r) => {
    current = (r && r.audioOutput) || null;
    if (current && current.deviceId) lastDevId = null; // invalide le sink en cache
    render();
  });
}

function setOutput(dev) {
  current = dev;
  lastDevId = null;
  chrome.storage.local.set({ audioOutput: dev });
  render();
}

function growName(base, taken) {
  let name = base;
  let n = 2;
  while (taken.has(name)) name = base + ' (' + n++ + ')';
  taken.add(name);
  return name;
}

function render() {
  const activeId = (current && current.deviceId) || '';
  document.querySelectorAll('#devices .sel').forEach((el) => {
    el.classList.toggle('active', el.dataset.id === activeId);
  });
}

function renderDevices(devs) {
  devicesEl.innerHTML = '';
  const taken = new Set();
  devs.forEach((d) => {
    const el = document.createElement('button');
    el.className = 'sel';
    el.dataset.id = d.deviceId;
    const n = growName(d.label || 'Périphérique de sortie', taken);
    const id = d.deviceId || '';
    el.innerHTML = '<span class="name"></span><span class="desc"></span>';
    el.querySelector('.name').textContent = n;
    el.querySelector('.desc').textContent = id ? 'ID : ' + id : '';
    el.addEventListener('click', () => {
      setOutput({ deviceId: id, label: n });
      statusEl.className = 'status ok';
      statusEl.textContent = 'Sortie sélectionnée : ' + n;
    });
    devicesEl.appendChild(el);
  });
  render();
}

function refreshList() {
  statusEl.className = 'status';
  statusEl.textContent = 'Recherche des sorties audio…';
  navigator.mediaDevices.enumerateDevices()
    .then((devs) => {
      if (devs.some((d) => d.kind === 'audiooutput' && d.label)) return devs;
      return navigator.mediaDevices.getUserMedia({ audio: true })
        .then((s) => { try { s.getTracks().forEach((t) => t.stop()); } catch {} })
        .then(() => navigator.mediaDevices.enumerateDevices())
        .catch(() => devs);
    })
    .then((devs) => {
      const outs = devs.filter((d) =>
        d.kind === 'audiooutput' &&
        d.deviceId !== 'default' &&
        d.deviceId !== 'communications' &&
        d.deviceId !== '');
      renderDevices(outs);
      statusEl.className = 'status';
      statusEl.textContent = outs.length
        ? (outs.length + ' sortie(s) trouvée(s). Clique sur celle que tu veux utiliser, ou garde la sortie par défaut.')
        : 'Aucune sortie détectée outre la sortie par défaut — conserve la sortie par défaut.';
    })
    .catch(() => {
      statusEl.className = 'status';
      statusEl.textContent = 'Impossible d\'accéder aux périphériques audio.';
    });
}

btnDefault.addEventListener('click', () => {
  setOutput({ deviceId: '', label: 'Sortie par défaut (système)' });
  statusEl.className = 'status ok';
  statusEl.textContent = 'Sortie sélectionnée : système par défaut — la voix sortira dessus.';
});

btnRefresh.addEventListener('click', refreshList);

if (navigator.mediaDevices && navigator.mediaDevices.selectAudioOutput) {
  btnNative.classList.remove('hidden');
  btnNative.addEventListener('click', async () => {
    try {
      const d = await navigator.mediaDevices.selectAudioOutput();
      setOutput({ deviceId: d.deviceId, label: d.label || 'Sortie sélectionnée' });
      statusEl.className = 'status ok';
      statusEl.textContent = 'Sortie sélectionnée : ' + (d.label || 'sélectionnée');
      refreshList();
    } catch (e) {
      statusEl.className = 'status';
      statusEl.textContent = 'Sélection annulée.';
    }
  });
}

// --- Test d'écoute ---------------------------------------------------------
// Passe par le même chemin que les vrais TTS (Web Audio), ce qui vérifie que
// l'activation est valide et que la sortie sélectionnée fonctionne.
function testSound() {
  if (!activated || !actx || actx.state !== 'running') {
    hint('Clique d\'abord sur « Activer le son », puis teste à nouveau.');
    return;
  }
  statusEl.className = 'status';
  statusEl.textContent = 'Lecture du test…';
  const url = 'https://azar.multichat.cloud/tts?text=' +
    encodeURIComponent("Test audio de l'extension. Vous devriez m'entendre.") + '&lang=fr';
  fetch(url)
    .then((r) => { if (!r.ok) throw new Error('http ' + r.status); return r.arrayBuffer(); })
    .then((buf) => actx.decodeAudioData(buf.slice(0)))
    .then((decoded) => {
      playTts("Test audio de l'extension.", 'fr', decoded);
      statusEl.className = 'status ok';
      statusEl.textContent = 'Lecture lancée — tu dois m\'entendre maintenant.';
    })
    .catch((e) => {
      statusEl.className = 'status';
      statusEl.textContent = 'Échec du test : ' + (e && e.message || e);
    });
}

$('testBtn').addEventListener('click', testSound);

if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
  statusEl.className = 'status';
  statusEl.textContent = 'Votre navigateur ne permet pas de lister les sorties audio.';
} else {
  refreshList();
  navigator.mediaDevices.addEventListener('devicechange', refreshList);
  readStored();
}