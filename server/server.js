require('dotenv').config();
const { WebSocketServer } = require('ws');
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 4050;
const AUTH_PASS = process.env.AZAR_PASS || 'change-me';
const DISCORD_WEBHOOK_URL = process.env.DISCORD_WEBHOOK_URL || '';
const DISCORD_WEBHOOK_ENABLED = process.env.DISCORD_WEBHOOK_ENABLED !== 'false';

// Spotify : identité de l'app (client credentials, créés sur spotify dev).
const SPOTIFY_CLIENT_ID = process.env.SPOTIFY_CLIENT_ID || '';
const SPOTIFY_CLIENT_SECRET = process.env.SPOTIFY_CLIENT_SECRET || '';
const SPOTIFY_REDIRECT_URI = process.env.SPOTIFY_REDIRECT_URI || 'https://azar.multichat.cloud/callback';
// Jeton anti-CSRF pour le flow OAuth (dérivé du mot de passe serveur).
const SPOTIFY_OAUTH_STATE = Buffer.from('azar-spotify:' + AUTH_PASS).toString('base64');

// Page overlay OBS (source navigateur) servie sur /overlay
const OVERLAY_HTML = fs.readFileSync(path.join(__dirname, 'overlay.html'), 'utf8');
// Page overlay OBS dédiée à la géolocalisation du partenaire (IP + infos),
// servie sur /geo — séparée de l'overlay flash (deux sources OBS distinctes).
const GEO_OVERLAY_HTML = fs.readFileSync(path.join(__dirname, 'geo-overlay.html'), 'utf8');

// Le TLS est géré en amont par Nginx/Cloudflare (https://azar.multichat.cloud).
// Le serveur écoute donc en plain WS/HTTP sur le port 4050.
const server = http.createServer((req, res) => {
  const url = (req.url || '/').split('?')[0];

  // /overlay/ROOM/PASS (et /overlay/v3/ROOM/PASS) : room + pass dans le chemin
  // (incassable par proxies/caches), injectés directement dans le HTML servi.
  const match = /^\/overlay(?:\/v\d+)?\/([^/]+)\/([^/]+)\/?$/.exec(url);
  if (match) {
    const room = String(match[1]).trim().toUpperCase();
    const pass = String(match[2]).trim();
    if (room && pass) {
      const html = OVERLAY_HTML.replace(
        '//__OVERLAY_INJECT__',
        `injectedRoom = ${JSON.stringify(room)}; injectedPass = ${JSON.stringify(pass)};`
      );
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(html);
      return;
    }
  }

  if (url === '/overlay' || url === '/overlay.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(OVERLAY_HTML);
    return;
  }

  // /geo/ROOM/PASS (et /geo/v3/ROOM/PASS) : overlay géolocalisation du partenaire.
  // Même mécanisme d'injection que /overlay, mais page dédiée (IP + infos).
  const geoMatch = /^\/geo(?:\/v\d+)?\/([^/]+)\/([^/]+)\/?$/.exec(url);
  if (geoMatch) {
    const room = String(geoMatch[1]).trim().toUpperCase();
    const pass = String(geoMatch[2]).trim();
    if (room && pass) {
      const html = GEO_OVERLAY_HTML.replace(
        '//__GEO_OVERLAY_INJECT__',
        `injectedRoom = ${JSON.stringify(room)}; injectedPass = ${JSON.stringify(pass)};`
      );
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(html);
      return;
    }
  }

  if (url === '/geo' || url === '/geo-overlay.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(GEO_OVERLAY_HTML);
    return;
  }

  // --- Spotify OAuth (connecter le compte du live) ---
  if (url === '/spotify/login') {
    const params = new URLSearchParams({
      client_id: SPOTIFY_CLIENT_ID,
      response_type: 'code',
      redirect_uri: SPOTIFY_REDIRECT_URI,
      scope: 'user-modify-playback-state user-read-playback-state',
      state: SPOTIFY_OAUTH_STATE
    });
    res.writeHead(302, { Location: `https://accounts.spotify.com/authorize?${params.toString()}` });
    res.end();
    return;
  }

  if (url === '/callback') {
    handleSpotifyCallback(req, res);
    return;
  }

  if (url === '/spotify/status') {
    getSpotifyUserTokenSafe().then((connected) => {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ connected }));
    }).catch(() => {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ connected: false }));
    });
    return;
  }

  // --- TTS (synthèse vocale des messages des skippers) ---
  // Proxy vers le service TTS de Google : renvoie un MP3 que le client live
  // joue sur sa sortie audio choisie dans l'extension.
  if (url === '/tts') {
    const params = new URL(req.url || '', 'http://localhost').searchParams;
    const text = String(params.get('text') || '').slice(0, 300);
    const langRaw = String(params.get('lang') || 'fr');
    const lang = /^[a-z]{2}(-[A-Z]{2})?$/.test(langRaw) ? langRaw : 'fr';
    const ip = fwdIpFrom(req) || req.socket.remoteAddress || '?';

    if (!text) {
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      res.end('text required');
      return;
    }
    if (ttsLimited(ip)) {
      res.writeHead(429, { 'Content-Type': 'text/plain' });
      res.end('rate limited');
      return;
    }
    ttsProxy(text, lang, res);
    return;
  }

  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end('Azar Skip Remote server\n');
});

const wss = new WebSocketServer({ server });

const rooms = new Map();

// Rate-limit anti brute-force : tentatives de join échouées par IP
const failTrack = new Map();
const FAIL_WINDOW_MS = 60 * 1000;
const FAIL_MAX = 10;
const BAN_MS = 10 * 60 * 1000;

// Rate-limit de l'endpoint /tts : 60 synthèses/min/IP pour éviter l'abus.
const ttsHits = new Map();
const TTS_MAX_PER_MIN = 60;

function fwdIpFrom(req) {
  return (req.headers['x-forwarded-for'] || '').split(',')[0].trim();
}

function ttsLimited(ip) {
  const now = Date.now();
  const c = ttsHits.get(ip) || { start: now, n: 0 };
  if (now - c.start > 60 * 1000) { c.start = now; c.n = 0; }
  c.n++;
  ttsHits.set(ip, c);
  return c.n > TTS_MAX_PER_MIN;
}

// Génère le MP3 TTS via Google (endpoint "translate_tts", gratuit, sans clé)
async function ttsProxy(text, lang, res) {
  try {
    const upstream = await fetch(
      'https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=' + encodeURIComponent(lang) + '&q=' + encodeURIComponent(text),
      { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36' } }
    );
    if (!upstream.ok) {
      log(`[tts] upstream erreur ${upstream.status} lang=${lang}`);
      res.writeHead(502, { 'Content-Type': 'text/plain' });
      res.end('tts upstream ' + upstream.status);
      return;
    }
    const buf = Buffer.from(await upstream.arrayBuffer());
    res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': buf.length, 'Cache-Control': 'no-store' });
    res.end(buf);
  } catch (err) {
    log(`[tts] exception: ${err.message}`);
    res.writeHead(502, { 'Content-Type': 'text/plain' });
    res.end('tts error');
  }
}

function isBanned(ip) {
  const t = failTrack.get(ip);
  if (!t) return false;
  const now = Date.now();
  if (t.until && t.until > now) return true;
  if (now - t.start > FAIL_WINDOW_MS) { failTrack.delete(ip); return false; }
  return false;
}

function recordFail(ip) {
  const now = Date.now();
  const t = failTrack.get(ip) || { start: now, count: 0, until: 0 };
  if (now - t.start > FAIL_WINDOW_MS) { t.start = now; t.count = 0; }
  t.count++;
  if (t.count >= FAIL_MAX) t.until = now + BAN_MS;
  failTrack.set(ip, t);
}

function now() {
  return new Date().toISOString();
}

function log(...args) {
  console.log(`[${now()}]`, ...args);
}

// --- Webhook Discord ---------------------------------------------------------

// Garde-fou anti-spam : on n'envoie un webhook que si la même (room, ip, rôle)
// n'a pas déjà été notifiée récemment.
const lastNotified = new Map();
const NOTIFY_COOLDOWN_MS = 5 * 60 * 1000;

// Cache des géolocalisations par IP (10 min) pour ne pas rafraîchir à chaque event.
const geoCache = new Map();
const GEO_CACHE_MS = 10 * 60 * 1000;

async function lookupGeo(ip) {
  if (!ip) return null;
  const cached = geoCache.get(ip);
  if (cached && Date.now() - cached.at < GEO_CACHE_MS) return cached.data;

  try {
    // ip-api.com (gratuit, http, limit 45 req/min). On force ipv4.
    const res = await fetch(`http://ip-api.com/json/${encodeURIComponent(ip)}?fields=status,countryCode,country,city,flag,query&lang=fr`);
    const json = await res.json();
    const data = json.status === 'success'
      ? json
      : null;
    if (data) geoCache.set(ip, { at: Date.now(), data });
    return data;
  } catch {
    return null;
  }
}

async function sendDiscordWebhook(embed) {
  if (!DISCORD_WEBHOOK_ENABLED || !DISCORD_WEBHOOK_URL) return;
  try {
    const res = await fetch(DISCORD_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ embeds: [embed] })
    });
    if (!res.ok) log(`[webhook] Discord erreur ${res.status}`);
  } catch (err) {
    log(`[webhook] Discord exception: ${err.message}`);
  }
}

async function notifyJoin(role, ip, roomId) {
  if (!DISCORD_WEBHOOK_ENABLED || !DISCORD_WEBHOOK_URL) return;
  if (!ip || ip === 'unknown') return;

  // Antispam : la même combinaison n'est pas re-notifiée tant qu'elle est "fraîche"
  const key = `${roomId}|${ip}|${role}`;
  const last = lastNotified.get(key);
  if (last && Date.now() - last < NOTIFY_COOLDOWN_MS) return;
  lastNotified.set(key, Date.now());

  const ipv4 = String(ip).replace(/^::ffff:/, '');
  const geo = await lookupGeo(ipv4);

  const flag = geo?.flag || '';
  const country = geo?.country || 'inconnu';
  const city = geo?.city || '';

  const embed = {
    color: role === 'live' ? 0x2ecc71 : 0x3498db,
    title: role === 'live' ? '🎥 LIVE connecté' : '⏭️ Skipper connecté',
    fields: [
      { name: 'Room', value: roomId || '?', inline: true },
      { name: 'Rôle', value: role || '?', inline: true },
      { name: 'IP', value: `\`${ipv4}\``, inline: true },
      { name: 'Pays', value: `${flag} ${country}`, inline: true }
    ],
    timestamp: new Date().toISOString()
  };

  await sendDiscordWebhook(embed);
}

// -----------------------------------------------------------------------------

// --- Spotify (recherche + contrôle du compte du live, côté serveur) ----------
// 2 tokens séparés :
//  - client-credentials : recherche de morceaux (spotifySearch)
//  - OAuth (autorisé par le live) : contrôle de la lecture (play/playpause/next/prev)

const SPOTIFY_TOKEN_FILE = path.join(__dirname, '.spotify-token.json');

let spotifyClientToken = null;
let spotifyClientTokenExp = 0;

function spotifyBasicAuth() {
  return Buffer.from(SPOTIFY_CLIENT_ID + ':' + SPOTIFY_CLIENT_SECRET).toString('base64');
}

// Lit la réponse et tente de la parser en JSON ; si elle n'est pas du JSON
// (erreur réseau, page HTML, rate-limit…), renvoie un objet lisible avec le
// corps brut pour un diagnostic clair au lieu d'un crash "Unexpected token".
async function safeJson(res) {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return { __raw: text.slice(0, 300), __status: res.status };
  }
}

async function getSpotifyClientToken() {
  if (spotifyClientToken && Date.now() < spotifyClientTokenExp) return spotifyClientToken;
  if (!SPOTIFY_CLIENT_ID || !SPOTIFY_CLIENT_SECRET) throw new Error('SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET non configurés');
  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: 'Basic ' + spotifyBasicAuth()
    },
    body: 'grant_type=client_credentials'
  });
  const json = await safeJson(res);
  if (!json.access_token) {
    const raw = json.__raw ? (' — ' + json.__raw) : '';
    throw new Error('Token Spotify refusé (' + res.status + ')' + raw);
  }
  spotifyClientToken = json.access_token;
  spotifyClientTokenExp = Date.now() + (json.expires_in || 3600) * 1000 - 60000;
  return spotifyClientToken;
}

async function spotifySearch(query, ws) {
  try {
    const token = await getSpotifyClientToken();
    const url = 'https://api.spotify.com/v1/search?type=track&limit=20&q=' + encodeURIComponent(query);
    const res = await fetch(url, { headers: { Authorization: 'Bearer ' + token } });
    const json = await safeJson(res);
    if (!json.tracks) {
      const raw = json.__raw ? (' — ' + json.__raw) : '';
      throw new Error('Recherche Spotify refusée (' + res.status + ')' + raw);
    }
    const tracks = (json.tracks?.items || []).map((t) => ({
      id: t.id,
      name: t.name,
      artists: (t.artists || []).map((a) => a.name),
      uri: t.uri,
      link: t.external_urls?.spotify || ''
    }));
    send(ws, { type: 'spotifyResults', query, tracks });
  } catch (err) {
    log(`[spotify] search erreur: ${err.message}`);
    send(ws, { type: 'error', message: 'Recherche Spotify indisponible : ' + err.message });
  }
}

// --- OAuth (compte du live) ---

function loadSpotifyStore() {
  try {
    return JSON.parse(fs.readFileSync(SPOTIFY_TOKEN_FILE, 'utf8'));
  } catch {
    return null;
  }
}

function saveSpotifyStore(store) {
  fs.writeFileSync(SPOTIFY_TOKEN_FILE, JSON.stringify(store, null, 2));
}

async function getSpotifyUserToken(forceRefresh = false) {
  const store = loadSpotifyStore();
  if (!store || !store.refresh_token) {
    const e = new Error('spotify-non-connecte');
    e.spotifyNotConnected = true;
    throw e;
  }
  if (!forceRefresh && store.access_token && Date.now() < (store.expires_at || 0)) return store.access_token;

  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: 'Basic ' + spotifyBasicAuth()
    },
    body: 'grant_type=refresh_token&refresh_token=' + encodeURIComponent(store.refresh_token)
  });
  const json = await safeJson(res);
  if (!json.access_token) {
    const raw = json.__raw ? (' — ' + json.__raw) : '';
    log(`[spotify] refresh token refusé (${res.status})${raw}`);
    const e = new Error('spotify-refresh-echec');
    e.spotifyNotConnected = true;
    throw e;
  }
  store.access_token = json.access_token;
  store.expires_at = Date.now() + (json.expires_in || 3600) * 1000 - 60000;
  if (json.refresh_token) store.refresh_token = json.refresh_token;
  saveSpotifyStore(store);
  return store.access_token;
}

async function getSpotifyUserTokenSafe() {
  try {
    await getSpotifyUserToken();
    return true;
  } catch {
    return false;
  }
}

function handleSpotifyCallback(req, res) {
  const respond = (html, status = 200) => {
    res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Azar Remote · Spotify</title><style>
      *{box-sizing:border-box;margin:0;padding:0}
      body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;background:linear-gradient(160deg,#0d0d0f,#17171c 60%,#0f1a14);color:#e8e8ec;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px}
      .card{background:rgba(255,255,255,.045);border:1px solid rgba(255,255,255,.09);border-radius:20px;padding:44px 40px;max-width:420px;width:100%;text-align:center;box-shadow:0 20px 60px rgba(0,0,0,.5);backdrop-filter:blur(8px)}
      .icon{width:76px;height:76px;border-radius:50%;display:grid;place-items:center;margin:0 auto 22px;font-size:34px}
      .ok-bg{background:rgba(29,185,84,.16);border:1px solid rgba(29,185,84,.45)}
      .err-bg{background:rgba(239,106,106,.14);border:1px solid rgba(239,106,106,.45)}
      h1{font-size:22px;font-weight:700;margin-bottom:12px;letter-spacing:.2px}
      p{color:#a9a9b3;font-size:14px;line-height:1.6;margin-bottom:24px}
      .spinner{width:22px;height:22px;border:3px solid rgba(29,185,84,.25);border-top-color:#1db954;border-radius:50%;animation:spin .8s linear infinite;margin:8px auto 14px}
      @keyframes spin{to{transform:rotate(360deg)}}
      .meta{font-size:12px;color:#6f6f7a}
      .badge{display:inline-flex;align-items:center;gap:8px;background:rgba(29,185,84,.12);border:1px solid rgba(29,185,84,.4);color:#3ddc84;font-weight:600;font-size:13px;padding:8px 14px;border-radius:999px;margin-top:6px}
      .badge .dot{width:8px;height:8px;border-radius:50%;background:#1db954;animation:pulse 1.6s ease-in-out infinite}
      @keyframes pulse{0%,100%{opacity:1}50%{opacity:.35}}
      .btn{display:inline-block;margin-top:18px;background:#1db954;color:#04240f;font-weight:700;font-size:14px;padding:11px 22px;border-radius:999px;text-decoration:none}
      .btn:active{transform:translateY(1px)}
      .ttp{margin-top:22px;font-size:11px;color:#6f6f7a}
    </style></head><body><div class="card">${html}</div></body></html>`);
  };

  const params = new URL(req.url || '', 'http://localhost').searchParams;
  const code = params.get('code');
  const state = params.get('state');
  const error = params.get('error');

  if (error) return respond(`
    <div class="icon err-bg">✕</div>
    <h1>Autorisation refusée</h1>
    <p>Le lien entre Azar Remote et ton compte Spotify n'a pas pu être établi.</p>
    <a class="btn" href="/spotify/login">Réessayer</a>
    <div class="ttp">Tu peux fermer cet onglet.</div>`);
  if (!code) return respond(`
    <div class="icon err-bg">✕</div>
    <h1>Aucun code reçu</h1>
    <p>La réponse de Spotify est incomplète. Recommence depuis l'extension.</p>
    <a class="btn" href="/spotify/login">Réessayer</a>`);
  if (state !== SPOTIFY_OAUTH_STATE) return respond(`
    <div class="icon err-bg">✕</div>
    <h1>Vérification échouée</h1>
    <p>La requête n'a pas passé la vérification de sécurité (CSRF).</p>
    <div class="ttp">Tu peux fermer cet onglet.</div>`, 403);

  (async () => {
    const res2 = await fetch('https://accounts.spotify.com/api/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Authorization: 'Basic ' + spotifyBasicAuth()
      },
      body: 'grant_type=authorization_code&code=' + encodeURIComponent(code) +
        '&redirect_uri=' + encodeURIComponent(SPOTIFY_REDIRECT_URI)
    });
    const json = await safeJson(res2);
    if (!json.access_token || !json.refresh_token) {
      const raw = json.__raw ? (' — ' + json.__raw) : '';
      log(`[spotify] callback: échange code refusé (${res2.status})${raw}`);
      return respond(`
        <div class="icon err-bg">✕</div>
        <h1>Échange du code échoué</h1>
        <p>Spotify a refusé la connexion. Réessaie depuis le bouton «&nbsp;Connecter&nbsp;» de l'extension.</p>
        <a class="btn" href="/spotify/login">Réessayer</a>
        <div class="ttp">Tu peux fermer cet onglet.</div>`);
    }
    saveSpotifyStore({
      access_token: json.access_token,
      refresh_token: json.refresh_token,
      expires_at: Date.now() + (json.expires_in || 3600) * 1000 - 60000
    });
    log('[spotify] compte Spotify du live connecté (OAuth)');
    respond(`
      <div class="icon ok-bg">✓</div>
      <div class="spinner"></div>
      <h1>Spotify connecté</h1>
      <p>Ton compte Spotify est maintenant relié à Azar Remote. Le skipper peut contrôler ta musique.</p>
      <span class="badge"><span class="dot"></span>Connecté — fermeture auto…</span>
      <div class="ttp">Cet onglet va se fermer tout seul.</div>
      <script>setTimeout(()=>window.close(),2500)</script>`);
  })().catch((e) => respond(`<h2>❌ Erreur : ${String(e.message || e)}</h2>`));
}

// --- Contrôle de la lecture (API Web) ---

function spotifyApiError(status) {
  const e = new Error('spotify-api-' + status);
  e.status = status;
  return e;
}

async function spotifyDeviceId(token) {
  const res = await fetch('https://api.spotify.com/v1/me/player/devices', {
    headers: { Authorization: 'Bearer ' + token }
  });
  const json = await safeJson(res);
  if (!json.devices) {
    const raw = json.__raw ? (' — ' + json.__raw) : '';
    const e = new Error('Spotify refuse la liste des appareils (' + res.status + ')' + raw);
    e.status = res.status;
    throw e;
  }
  const list = json.devices || [];
  if (!list.length) {
    const e = new Error('Aucun appareil Spotify actif (ouvrez l\'appli Spotify du live).');
    e.status = 0;
    throw e;
  }
  const active = list.find((d) => d.is_active) || list.find((d) => d.type === 'Computer') || list[0];
  return active.id;
}

// Anti-429 : la barre de volume de l'app envoie une commande par poucent pendant
// le drag. On n'appelle l'API Spotify qu'UNE fois, 2 s après le dernier réglage.
const VOLUME_DEBOUNCE_MS = 2000;
const volumeDebounce = new Map(); // roomId -> { timer, volume }

async function setSpotifyVolume(volume, ws) {
  const doVolume = async (token) => {
    const res = await fetch(`https://api.spotify.com/v1/me/player/volume?volume_percent=${encodeURIComponent(volume)}`, {
      method: 'PUT',
      headers: { Authorization: 'Bearer ' + token }
    });
    if (res.status === 404) throw new Error('Aucun appareil Spotify actif.');
    if (!res.ok && res.status !== 204) throw spotifyApiError(res.status);
  };
  try {
    let token = await getSpotifyUserToken();
    try {
      await doVolume(token);
    } catch (err) {
      if (err.status === 401) {
        token = await getSpotifyUserToken(true);
        await doVolume(token);
      } else {
        throw err;
      }
    }
    log(`[spotify] volume ${volume}% OK`);
  } catch (err) {
    log(`[spotify] volume erreur: ${err.message || err}`);
    send(ws, { type: 'error', message: 'Spotify : ' + (err.message || String(err)) });
  }
}

async function executeSpotifyCommand(msg, ws) {
  const action = String(msg.action || '');

  if (action === 'volume') {
    const volume = Math.max(0, Math.min(100, Math.round(Number(msg.volume))));
    if (!Number.isFinite(volume)) throw new Error('Volume musique invalide (attendu 0-100).');
    const roomId = ws.meta.room;
    const prev = volumeDebounce.get(roomId);
    if (prev) clearTimeout(prev.timer);
    volumeDebounce.set(roomId, {
      volume,
      timer: setTimeout(() => {
        volumeDebounce.delete(roomId);
        // Le skipper a peut-être quitté la room pendant le débounce.
        if (ws.readyState === ws.OPEN) setSpotifyVolume(volume, ws);
      }, VOLUME_DEBOUNCE_MS)
    });
    return;
  }

  const execute = async (token) => {
    if (action === 'play') {
      let uri = String(msg.uri || '').trim();
      if (!uri && msg.link) {
        const m = /track\/([A-Za-z0-9]+)/.exec(msg.link);
        if (m) uri = 'spotify:track:' + m[1];
      }
      if (!uri) throw new Error('Morceau invalide (uri/link manquant).');
      const deviceId = await spotifyDeviceId(token);
      const res = await fetch(`https://api.spotify.com/v1/me/player/play?device_id=${encodeURIComponent(deviceId)}`, {
        method: 'PUT',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ uris: [uri] })
      });
      if (res.status === 403 || res.status === 404) throw new Error('Lecture Spotify refusée (' + res.status + ') — Spotify Premium + appareil actif requis.');
      if (!res.ok) throw spotifyApiError(res.status);
    } else if (action === 'playpause') {
      const res = await fetch('https://api.spotify.com/v1/me/player', { headers: { Authorization: 'Bearer ' + token } });
      if (res.status === 204 || res.status === 404) throw new Error('Rien en lecture / aucun appareil actif.');
      if (!res.ok) throw spotifyApiError(res.status);
      const json = await safeJson(res);
      const path = json.is_playing ? 'pause' : 'play';
      const res2 = await fetch(`https://api.spotify.com/v1/me/player/${path}`, {
        method: 'PUT',
        headers: { Authorization: 'Bearer ' + token }
      });
      if (res2.status === 403 || res2.status === 404) throw new Error('Spotify refusé (' + res2.status + ') — Premium + appareil actif requis.');
      if (!res2.ok) throw spotifyApiError(res2.status);
    } else if (action === 'next' || action === 'prev') {
      const res = await fetch(`https://api.spotify.com/v1/me/player/${action}`, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token }
      });
      if (res.status === 404) throw new Error('Aucun appareil Spotify actif.');
      if (!res.ok && res.status !== 204) throw spotifyApiError(res.status);
    } else {
      throw new Error('Action Spotify inconnue : ' + action);
    }
  };

  try {
    let token = await getSpotifyUserToken();
    try {
      await execute(token);
    } catch (err) {
      if (err.status === 401) {
        token = await getSpotifyUserToken(true);
        await execute(token);
      } else {
        throw err;
      }
    }
    log(`[spotify] ${action} OK`);
  } catch (err) {
    const msgText = err.spotifyNotConnected
      ? 'Spotify non connecté — bouton « Connecter mon Spotify » dans l\'extension.'
      : (err.message || String(err));
    log(`[spotify] ${action} erreur: ${err.message || err}`);
    send(ws, { type: 'error', message: 'Spotify : ' + msgText });
  }
}

// --- « Now Playing » : état en cours de lecture du Spotify du live ----------
// Poussé en temps réel aux skippers (l'app C# affiche le morceau en cours).
// Léger : un seul poll global (~3 s) tant qu'au moins un skipper est connecté,
// et aucun requête si personne n'écoute. Radio « écoutée » par les skippers,
// pas par le live (aucun impact sur sa page).

const NOW_PLAYING_INTERVAL_MS = 3000;

let nowPlayingTimer = null;
let lastNowPlaying = null; // dernier snapshot, renvoyé à chaque nouveau skipper

function anySkippers() {
  for (const room of rooms.values()) {
    if (room.skippers.size > 0) return true;
  }
  return false;
}

function makeNowPlayingPayload(json, now) {
  const item = json.item;
  const track = item && item.id ? {
    id: item.id,
    name: item.name,
    artists: (item.artists || []).map((a) => a.name),
    album: (item.album && item.album.name) || '',
    cover: (item.album && item.album.images && item.album.images[0] && item.album.images[0].url) || '',
    duration_ms: item.duration_ms || 0,
    uri: item.uri || '',
    link: (item.external_urls && item.external_urls.spotify) || ''
  } : null;
  return {
    type: 'nowPlaying',
    connected: true,
    playing: !!json.is_playing,
    track,
    progress_ms: json.progress_ms || 0,
    updatedAt: now
  };
}

// Snapshot « currently playing » avec retry automatique sur 401 (token expiré).
async function currentNowPlayingSnapshot(now) {
  const fetchState = async (token) => {
    const res = await fetch('https://api.spotify.com/v1/me/player/currently-playing', {
      headers: { Authorization: 'Bearer ' + token }
    });
    if (res.status === 401) throw spotifyApiError(401);
    // 204 = rien en lecture / aucun appareil ; 404/202 = état indisponible.
    if (res.status === 204 || res.status === 404 || res.status === 202) {
      return { type: 'nowPlaying', connected: true, playing: false, track: null, progress_ms: 0, updatedAt: now };
    }
    if (!res.ok) throw spotifyApiError(res.status);
    return makeNowPlayingPayload(await safeJson(res), now);
  };

  let token;
  try {
    token = await getSpotifyUserToken();
    try {
      return await fetchState(token);
    } catch (err) {
      if (err.status === 401) {
        token = await getSpotifyUserToken(true);
        return await fetchState(token);
      }
      throw err;
    }
  } catch (err) {
    if (err.spotifyNotConnected) throw Object.assign(err, { errSpotifyNotConnected: true });
    throw err;
  }
}

async function pollNowPlaying() {
  if (!anySkippers()) return; // plus personne à notifier
  const now = Date.now();
  let payload = null;
  try {
    payload = await currentNowPlayingSnapshot(now);
  } catch (err) {
    if (err.errSpotifyNotConnected) {
      payload = { type: 'nowPlaying', connected: false, playing: false, track: null, progress_ms: 0, updatedAt: now };
    }
    // Autres erreurs transitoires : on garde le dernier snapshot, le poll suivant corrige.
  }
  if (!payload) return;
  lastNowPlaying = payload;
  const json = JSON.stringify(payload);
  for (const room of rooms.values()) {
    for (const sk of room.skippers) {
      if (sk.readyState === sk.OPEN) sk.send(json);
    }
  }
}

function startNowPlayingPolling() {
  if (nowPlayingTimer) return;
  nowPlayingTimer = setInterval(pollNowPlaying, NOW_PLAYING_INTERVAL_MS);
  pollNowPlaying(); // snapshot immédiat au premier skipper
}

function stopNowPlayingPolling() {
  if (nowPlayingTimer) { clearInterval(nowPlayingTimer); nowPlayingTimer = null; }
}

function stopNowPlayingIfOrphans() {
  if (nowPlayingTimer && !anySkippers()) stopNowPlayingPolling();
}

// -----------------------------------------------------------------------------

const DEFAULT_MODULES = { spotify: true, tts: true, flash: true };

function getRoom(roomId) {
  if (!rooms.has(roomId)) {
    rooms.set(roomId, { live: null, skippers: new Set(), overlays: new Set(), modules: { ...DEFAULT_MODULES }, geo: null, geoOverlay: null, volume: null, chatHistory: [], liveState: null });
  }
  return rooms.get(roomId);
}

// Envoie une erreur structurée à un client (le champ `code` permet à l'app
// skipper de distinguer les cas : module désactivé, pas de live, pass invalide…)
function replyError(ws, code, message) {
  send(ws, { type: 'error', code, message });
}

// Identité d'un skipper (IP + pays) transmise au live avec la commande « skip »,
// pour l'afficher dans le toast. Le pays passe par ip-api (cache 10 min).
async function skipperInfo(ws) {
  const ipv4 = String(ws.meta.ip || '?').replace(/^::ffff:/, '');
  try {
    const geo = await lookupGeo(ipv4);
    return {
      fromIp: ipv4,
      fromCountryCode: (geo && geo.countryCode) || '',
      fromCountry: (geo && geo.country) || 'inconnu'
    };
  } catch {
    return { fromIp: ipv4, fromCountryCode: '', fromCountry: 'inconnu' };
  }
}

// Diffuse l'état des modules à tous les clients de la room (skippers + overlays)
function broadcastModules(room) {
  const payload = JSON.stringify({ type: 'modules', modules: room.modules });
  const targets = [room.live, ...room.skippers, ...room.overlays];
  for (const s of targets) {
    if (s && s.readyState === s.OPEN) s.send(payload);
  }
}

// Règles d'Origin (anti CSWH) : on autorise les clients non-navigateurs, l'extension
// Chrome, et les domaines de confiance ; on refuse les autres origines web.
function originAllowed(req) {
  const origin = req.headers.origin
    || req.headers['sec-websocket-origin']
    || null;

  // Pas d'Origin = client non-navigateur (app WPF, script Node, wscat…) -> OK
  if (!origin || origin === 'null') return true;

  // Extension Chrome (id unique par paquet signé)
  if (/^chrome-extension:\/\//i.test(origin)) return true;

  // Domaines web de confiance
  const trusted = [
    'https://azar.multichat.cloud',
    'https://www.azar.multichat.cloud',
    'https://azarlive.com',
    'https://www.azarlive.com'
  ];
  return trusted.includes(origin.toLowerCase());
}

wss.on('connection', (ws, req) => {
  const rawIp = req.socket.remoteAddress || 'unknown';
  const fwdIp = (req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  const realIp = fwdIp || req.headers['x-real-ip'] || rawIp;
  ws.meta = { room: null, role: null, ip: realIp || 'unknown' };

  // Vérifier l'Origin au handshake (protection CSWH)
  if (!originAllowed(req)) {
    log(`[origin] REFUSÉ depuis ${ws.meta.ip} Origin=${req.headers.origin || '(none)'}`);
    ws.close(1008, 'Origine non autorisée');
    return;
  }

  log('NEW CONNECTION from', ws.meta.ip);

  ws.on('message', async (data) => {
    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return;
    }

    if (msg.type === 'join') {
      const roomId = String(msg.room || '').trim().toUpperCase();
      const role = String(msg.role || '').trim();
      const pass = String(msg.pass || '');

      if (!roomId || !['live', 'skipper', 'overlay'].includes(role)) return;

      // Anti brute-force : IP bannie, on refuse sans révéler de détail
      if (isBanned(ws.meta.ip)) {
        replyError(ws, 'banned', 'Trop de tentatives. Réessayez plus tard.');
        return;
      }

      // Authentification : mot de passe global requis au join
      if (pass !== AUTH_PASS) {
        recordFail(ws.meta.ip);
        replyError(ws, 'bad_pass', 'Mot de passe invalide.');
        if (!pass) log(`[join] REFUSÉ: champ pass VIDE (${ws.meta.ip}) room=${roomId} role=${role}`);
        else log(`[join] REFUSÉ: mot de passe invalide len_reçu=${pass.length} len_attendu=${AUTH_PASS.length} (${ws.meta.ip}) room=${roomId} role=${role}`);
        return;
      }

      // Quitter la room précédente
      leaveRoom(ws);

      ws.meta.room = roomId;
      ws.meta.role = role;

      const room = getRoom(roomId);

      if (role === 'live') {
        // Un seul live par room : remplacer l'ancien
        if (room.live && room.live !== ws && room.live.readyState === ws.OPEN) {
          room.live.close();
        }
        room.live = ws;
        room.geo = null; // on ne garde pas la géoloc du partenaire précédent
        room.volume = null; // ni le volume réglé précédemment
        room.chatHistory = []; // ni l'historique de chat de la session précédente
        room.liveState = null; // ni l'état page live précédent (l'extension le renverra)
      } else if (role === 'overlay') {
        room.overlays.add(ws);
      } else {
        room.skippers.add(ws);
      }

      send(ws, { type: 'joined', room: roomId, role });
      log(`[join] ${role} (${ws.meta.ip}) -> room ${roomId} (live=${!!room.live}, skippers=${room.skippers.size}, overlays=${room.overlays.size})`);

      // Un nouveau skipper doit connaître l'état des modules activés par le live
      // pour griser ses boutons (Spotify / TTS / Flash désactivés…).
      if (role === 'skipper' || role === 'overlay') {
        send(ws, { type: 'modules', modules: room.modules });
        // Et la géolocalisation du partenaire de chat en cours (si connue).
        if (room.geo && room.geo.ip) send(ws, { type: 'geo', ip: room.geo.ip, geo: room.geo.geo });
        // Et l'état d'affichage de la géoloc sur l'overlay OBS (on/off).
        if (room.geoOverlay) send(ws, { type: 'geoOverlay', enable: room.geoOverlay.enable });
        // Et le volume de conversation réglé par un skipper (pour initialiser la barre).
        if (room.volume) send(ws, { type: 'volume', volume: room.volume.value });
        // Et l'historique de messages scrapés disponible (recréer la boite de chat).
        if (room.chatHistory.length) send(ws, { type: 'chatHistory', messages: room.chatHistory });
        // Et l'état réel de la page live (en conversation ? messagerie ouverte ?)
        if (room.liveState) send(ws, { type: 'liveState', inChat: room.liveState.inChat, chatOpen: room.liveState.chatOpen });
      }
      // Quand le live rejoint, on rappelle l'état des modules à toute la room.
      if (role === 'live') broadcastModules(room);

      // Now Playing Spotify : chaque skipper reçoit le dernier état en cours et
      // lance le poll périodique (arrêté quand plus aucun skipper n'est là).
      if (role === 'skipper') {
        if (lastNowPlaying) send(ws, lastNowPlaying);
        startNowPlayingPolling();
      }

      // Webhook Discord : notify la connexion live/skipper dans la room
      if (role === 'live' || role === 'skipper') notifyJoin(role, ws.meta.ip, roomId);
    }

    // Le live active/désactive les modules autorisés aux skippers
    // (Spotify, TTS, Flash). Servi à tous les clients de la room.
    if (msg.type === 'modules' && ws.meta.role === 'live' && ws.meta.room) {
      const m = msg.modules && typeof msg.modules === 'object' ? msg.modules : {};
      const room = rooms.get(ws.meta.room);
      if (room) {
        for (const key of Object.keys(DEFAULT_MODULES)) {
          if (typeof m[key] === 'boolean') room.modules[key] = m[key];
        }
        broadcastModules(room);
        log(`[modules] room ${ws.meta.room} -> ${JSON.stringify(room.modules)}`);
      }
    }

    // Recherche Spotify : le skipper envoie une requête, le serveur répond
    // avec les résultats (la clé API reste côté serveur).
    if (msg.type === 'spotifySearch' && ws.meta.room) {
      const room = rooms.get(ws.meta.room);
      if (!room) return;
      if (!room.live || room.live.readyState !== room.live.OPEN) {
        replyError(ws, 'no_live', 'Aucun live connecté dans cette room.');
        return;
      }
      if (room && room.modules.spotify === false) {
        replyError(ws, 'module_disabled', 'Module Spotify désactivé par le live.');
        return;
      }
      const query = String(msg.query || '').trim().slice(0, 200);
      if (query) spotifySearch(query, ws);
    }

    // Commande Spotify (play/playpause/next/prev) : exécutée par le serveur
    // sur le compte du live autorisé via OAuth.
    if (msg.type === 'spotify' && ws.meta.room) {
      const room = rooms.get(ws.meta.room);
      if (!room) return;
      if (!room.live || room.live.readyState !== room.live.OPEN) {
        replyError(ws, 'no_live', 'Aucun live connecté dans cette room.');
        return;
      }
      if (room && room.modules.spotify === false) {
        replyError(ws, 'module_disabled', 'Module Spotify désactivé par le live.');
        return;
      }
      if (msg.action === 'volume') {
        const pct = Math.round(Number(msg.volume));
        const volume = Number.isFinite(pct) ? Math.max(0, Math.min(100, pct)) : null;
        if (volume === null) {
          replyError(ws, 'bad_volume', 'Volume musique invalide (attendu 0-100).');
          return;
        }
        executeSpotifyCommand({ action: 'volume', volume }, ws);
        return;
      }
      executeSpotifyCommand(msg, ws);
    }

    // Message TTS : le skipper envoie un texte, le serveur le relaie au live
    // qui le prononce sur sa sortie audio (MP3 généré via /tts côté live).
    if (msg.type === 'tts' && ws.meta.room) {
      const room = rooms.get(ws.meta.room);
      if (!room) return;
      if (room.modules.tts === false) {
        replyError(ws, 'module_disabled', 'Module TTS désactivé par le live.');
        return;
      }
      if (!room.live || room.live.readyState !== room.live.OPEN) {
        replyError(ws, 'no_live', 'Aucun live connecté dans cette room.');
        return;
      }
      const text = String(msg.text || '').slice(0, 300);
      if (!text.trim()) {
        replyError(ws, 'empty_text', 'Message TTS vide.');
        return;
      }
      const langRaw = String(msg.lang || 'fr');
      const lang = /^[a-z]{2}(-[A-Z]{2})?$/.test(langRaw) ? langRaw : 'fr';
      send(room.live, { type: 'tts', text, lang, from: ws.meta.role || 'skipper' });
      log(`[tts] room ${ws.meta.room} -> live: "${text}" (sender=${ws.meta.role}, ${ws.meta.ip}, lang=${lang})`);
    }

    if (msg.type === 'skip' || msg.type === 'esc' || msg.type === 'country' || msg.type === 'start' || msg.type === 'flash' || msg.type === 'flashStart' || msg.type === 'flashEnd' || msg.type === 'chat' || msg.type === 'volume') {
      const action = msg.type;
      const skipFrom = ws.meta.role || '?';
      const room = ws.meta.room ? rooms.get(ws.meta.room) : null;

      if (!room) {
        log(`[${action}] IGNORED: sender (${skipFrom}, ${ws.meta.ip}) n'est pas dans une room`);
        return;
      }

      // Module Flash : les commandes flash sont désactivables par le live
      if ((action === 'flash' || action === 'flashStart' || action === 'flashEnd') && room.modules.flash === false) {
        replyError(ws, 'module_disabled', 'Module Flash désactivé par le live.');
        return;
      }

      if (!room.live || room.live.readyState !== ws.OPEN) {
        log(`[${action}] IMPOSSIBLE: room ${ws.meta.room}: AUCUN LIVE connecté (live=${!!room.live}). Sender=${skipFrom}(${ws.meta.ip}), skippers=${room.skippers.size}`);
        replyError(ws, 'no_live', 'Aucun live connecté dans cette room.');
        return;
      }

      if (action === 'country') {
        send(room.live, { type: 'country', country: String(msg.country || '').toUpperCase() });
      } else if (action === 'skip') {
        // Le live affiche un toast « L'utilisateur a été skip » avec l'IP et le
        // pays du skipper : on lui transmet ces infos avec la commande.
        const info = await skipperInfo(ws);
        send(room.live, { type: 'skip', ...info });
      } else if (action === 'chat') {
        // Messagerie de la conversation côté live : le skipper peut ouvrir/
        // fermer la boite (open/toggle), y écrire un texte (text) et l'envoyer
        // (send). On ne relaie que les champs connus, text tronqué à 400.
        const payload = { type: 'chat' };
        if (typeof msg.open === 'boolean') payload.open = msg.open;
        else if (typeof msg.toggle === 'boolean') payload.toggle = msg.toggle;
        if (typeof msg.text === 'string') payload.text = String(msg.text).slice(0, 400);
        if (msg.send === true) payload.send = true;
        send(room.live, payload);
      } else if (action === 'volume') {
        // Volume de la conversation (0-100) réglé par un skipper : appliqué en
        // direct par l'extension sur les éléments audio/vidéo de la page live.
        // Caché par room pour initialiser la barre des nouveaux skippers.
        const n = Math.round(Number(msg.volume));
        const volume = Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : null;
        if (volume === null) {
          replyError(ws, 'bad_volume', 'Volume invalide (attendu 0-100).');
          return;
        }
        room.volume = { value: volume, ts: Date.now() };
        send(room.live, { type: 'volume', volume });
      } else {
        send(room.live, { type: action });
      }

      // Les commandes flash sont aussi relayées aux overlays OBS présents dans la room
      if (action === 'flash' || action === 'flashStart' || action === 'flashEnd') {
        for (const ov of room.overlays) {
          if (ov.readyState === ov.OPEN) send(ov, { type: action });
        }
      }

      if (action === 'skip') {
        log(`[skip] OK: room ${ws.meta.room} -> live (sender=${skipFrom}, ip=${ws.meta.ip})`);
      } else {
        log(`[${action}] OK: room ${ws.meta.room} -> envoyé au live (sender=${skipFrom}, ${ws.meta.ip})`);
      }
    }

    // Relais d'un log/notification du live vers les skippers de la room
    if (msg.type === 'log' && ws.meta.role === 'live' && ws.meta.room) {
      const text = String(msg.message || '').slice(0, 500);
      const room = rooms.get(ws.meta.room);
      if (room) {
        for (const sk of room.skippers) {
          if (sk.readyState === sk.OPEN) send(sk, { type: 'log', message: text });
        }
      }
      log(`[log] room ${ws.meta.room} -> skippers: "${text}"`);
    }

    // Le live localise la personne du chat Azar (IP capturée par l'extension via
    // WebRTC, géolocalisée avec la clé API saisie dans le popup) et la transmet
    // aux skippers — l'app C# affiche l'IP et les infos de géolocalisation.
    if (msg.type === 'notifyGeo' && ws.meta.role === 'live' && ws.meta.room) {
      const room = rooms.get(ws.meta.room);
      if (room) {
        const ip = String(msg.ip || '').trim().slice(0, 45);
        const geo = msg.geo && typeof msg.geo === 'object' ? msg.geo : null;
        room.geo = { ip: ip || null, geo, ts: Date.now() };
        const payload = { type: 'geo', ip, geo };
        for (const sk of room.skippers) {
          if (sk.readyState === sk.OPEN) send(sk, payload);
        }
        // Les overlays OBS reçoivent aussi la géoloc : quand « l'overlay geo »
        // est activé, ils affichent l'IP + les infos du partenaire à l'écran.
        for (const ov of room.overlays) {
          if (ov.readyState === ov.OPEN) send(ov, payload);
        }
        log(`[geo] room ${ws.meta.room} -> skippers+overlays: ip=${ip} geo=${geo ? JSON.stringify(geo).slice(0, 140) : 'absente'}`);
      }
    }

    // Le live ou un skipper active/désactive l'affichage de la géolocalisation
    // du partenaire (IP + infos) sur l'overlay OBS de la room (flashes).
    // « enable: true » affiche le panneau, « enable: false » le masque.
    if (msg.type === 'geoOverlay' && ws.meta.room && (ws.meta.role === 'live' || ws.meta.role === 'skipper')) {
      const room = rooms.get(ws.meta.room);
      if (room) {
        const enable = !!msg.enable;
        room.geoOverlay = { enable, ts: Date.now() };
        // Diffuser l'état à TOUTE la room (live, skippers, overlays) : chaque
        // app skipper resynchronise ainsi son bouton d'affichage du widget IP
        // sur l'état RÉEL (même si un autre skipper ou le live l'a changé).
        const state = { type: 'geoOverlay', enable };
        const targets = [room.live, ...room.skippers, ...room.overlays];
        for (const s of targets) {
          if (s && s.readyState === s.OPEN) send(s, state);
        }
        // À la mise en service, on renvoie la dernière géoloc connue pour un
        // affichage immédiat (reste à « en attente… » s'il n'y a rien).
        if (enable && room.geo && room.geo.ip) {
          const cached = { type: 'geo', ip: room.geo.ip, geo: room.geo.geo };
          for (const ov of room.overlays) {
            if (ov.readyState === ov.OPEN) send(ov, cached);
          }
        }
        log(`[geoOverlay] room ${ws.meta.room} -> tous (live+skippers+overlays): ${enable ? 'ON' : 'OFF'} (par ${ws.meta.role}, ${ws.meta.ip})`);
      }
    }

    // Le live relaie les messages de la messagerie Azar qu'il scrape (extension)
    // afin que l'app skipper recrée la boite de chat en temps réel.
    // « from » : "partner" = l'interlocuteur, "me" = le live.
    if (msg.type === 'chatIn' && ws.meta.role === 'live' && ws.meta.room) {
      const room = rooms.get(ws.meta.room);
      if (room) {
        const text = String(msg.text || '').trim().slice(0, 400);
        const from = msg.from === 'me' || msg.from === 'partner' ? msg.from : 'partner';
        if (!text) return;
        const payload = { type: 'chatIn', text, from, ts: Date.now() };
        room.chatHistory.push(payload);
        if (room.chatHistory.length > 50) room.chatHistory.shift();
        for (const sk of room.skippers) {
          if (sk.readyState === sk.OPEN) send(sk, payload);
        }
        log(`[chatIn] room ${ws.meta.room} -> skippers: [${from}] "${text.slice(0, 60)}" (${ws.meta.ip})`);
      }
    }

    // Le live remonte l'état réel de sa page (conversation en cours, messagerie
    // ouverte/fermée) — l'extension le poll et ne l'envoie que sur changement.
    // État caché par room, diffusé aux skippers qui resynchronisent leur UI.
    if (msg.type === 'liveState' && ws.meta.role === 'live' && ws.meta.room) {
      const room = rooms.get(ws.meta.room);
      if (room) {
        room.liveState = { inChat: !!msg.inChat, chatOpen: !!msg.chatOpen, ts: Date.now() };
        for (const sk of room.skippers) {
          if (sk.readyState === sk.OPEN) send(sk, { type: 'liveState', inChat: room.liveState.inChat, chatOpen: room.liveState.chatOpen });
        }
        log(`[liveState] room ${ws.meta.room} -> skippers: inChat=${room.liveState.inChat}, chatOpen=${room.liveState.chatOpen} (${ws.meta.ip})`);
      }
    }

    // Erreur structurée de messagerie en provenance du live (échec d'ouverture,
    // zone de saisie introuvable…) : relayée aux skippers pour un handling
    // explicite (code) en plus du message affichable. Codes : not_in_chat,
    // no_chat_button, no_textarea, no_collapse.
    if (msg.type === 'chatError' && ws.meta.role === 'live' && ws.meta.room) {
      const room = rooms.get(ws.meta.room);
      if (room) {
        const code = String(msg.code || 'chat_error');
        const text = String(msg.message || '').slice(0, 300);
        for (const sk of room.skippers) {
          if (sk.readyState === sk.OPEN) send(sk, { type: 'chatError', code, message: text });
        }
        log(`[chatError] room ${ws.meta.room} -> skippers: code=${code} "${text.slice(0, 60)}" (${ws.meta.ip})`);
      }
    }
  });

  ws.on('close', () => {
    leaveRoom(ws);
  });

  ws.on('error', () => {
    leaveRoom(ws);
  });
});

function leaveRoom(ws) {
  if (!ws.meta.room) return;
  const room = rooms.get(ws.meta.room);
  if (!room) return;

  if (ws.meta.role === 'live' && room.live === ws) {
    room.live = null;
  } else if (ws.meta.role === 'overlay') {
    room.overlays.delete(ws);
  } else {
    room.skippers.delete(ws);
  }

  console.log(`[leave] ${ws.meta.role} (${ws.meta.ip}) <- room ${ws.meta.room} (live=${!!room.live}, skippers=${room.skippers.size}, overlays=${room.overlays.size})`);

  if (!room.live && room.skippers.size === 0 && room.overlays.size === 0) {
    rooms.delete(ws.meta.room);
  }

  ws.meta.room = null;
  ws.meta.role = null;

  // Plus aucun skipper nulle part : arrêter le poll Now Playing Spotify.
  stopNowPlayingIfOrphans();
}

function send(ws, obj) {
  if (ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify(obj));
  }
}

server.listen(PORT, () => {
  console.log(`Azar Skip Remote server listening on ws://localhost:${server.address().port} (TLS géré par Nginx -> wss://azar.multichat.cloud)`);
});
