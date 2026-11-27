const WebSocket = require('ws');
const PASS = process.env.AZAR_PASS;
if (!PASS) { console.error('AZAR_PASS requis'); process.exit(1); }
const ROOM = 'GOV' + Math.floor(Math.random() * 10000);
const URL = process.env.WS_URL || 'wss://azar.multichat.cloud';

const WAIT = 3500;
function join(role) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(URL);
    const msgs = [];
    ws.on('message', (d) => {
      let m; try { m = JSON.parse(d.toString()); } catch { return; }
      msgs.push(m);
      if (m.type === 'joined') resolve({ ws, m, msgs });
    });
    ws.on('error', reject);
    ws.on('close', () => reject(new Error('close pendant join ' + role)));
    setTimeout(() => reject(new Error('timeout join ' + role)), 8000);
    ws.on('open', () => ws.send(JSON.stringify({ type: 'join', room: ROOM, role, pass: PASS })));
  });
}
async function waitFor(msgs, pred, ms = WAIT) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const hit = msgs.find(pred);
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, 120));
  }
  return null;
}
const check = (label, cond, extra = '') => {
  console.log((cond ? 'TEST OK' : 'TEST KO') + ': ' + label + (cond ? '' : ' ' + extra));
  if (!cond) process.exitCode = 1;
};

(async () => {
  const { ws: live, msgs: liveMsgs } = await join('live');
  const { ws: skipper, msgs: skMsgs } = await join('skipper');
  const geo = { status: 'success', country: 'Switzerland', countryCode: 'CH', city: 'Zurich', isp: 'Anycast GmbH', lat: 47.37, lon: 8.55 };
  liveMsgs.push; skMsgs.push;

  // 1) Overlay au join : modules, pas de geoOverlay (jamais activé)
  const { ws: ov, msgs: ovMsgs } = await join('overlay');
  check('overlay reçoit modules au join', !!(await waitFor(ovMsgs, (m) => m.type === 'modules')));
  check('pas de geoOverlay si jamais activé', !ovMsgs.some((m) => m.type === 'geoOverlay'));

  // 2) notifyGeo : l'overlay ET le skipper reçoivent le geo
  live.send(JSON.stringify({ type: 'notifyGeo', ip: '185.214.152.245', geo }));
  const geoRecv = await waitFor(ovMsgs, (m) => m.type === 'geo' && m.ip === '185.214.152.245');
  check('overlay reçoit geo après notifyGeo', !!geoRecv && geoRecv.geo.city === 'Zurich');
  check('skipper reçoit aussi le geo', !!(await waitFor(skMsgs, (m) => m.type === 'geo')));

  // 3) geoOverlay ON depuis le skipper : geoOverlay ON + replay de la geo APRES
  skipper.send(JSON.stringify({ type: 'geoOverlay', enable: true }));
  await waitFor(ovMsgs, (m) => m.type === 'geoOverlay' && m.enable === true);
  const onIdx = ovMsgs.findIndex((m) => m.type === 'geoOverlay' && m.enable === true);
  const geoAfterOn = await waitFor(ovMsgs, (m, i) => m.type === 'geo' && i > onIdx);
  const replayReal = await (async () => { const d = Date.now() + WAIT; while (Date.now() < d) { const i = ovMsgs.findLastIndex((m) => m.type === 'geo' && m.ip === '185.214.152.245'); if (i > onIdx) return i; await new Promise((r) => setTimeout(r, 120)); } return -1; })();
  check('geoOverlay ON reçu (enable=true)', onIdx >= 0);
  check('geo caché rejoué après l\'activation', replayReal >= 0);

  // 4) geoOverlay OFF
  skipper.send(JSON.stringify({ type: 'geoOverlay', enable: false }));
  check('geoOverlay OFF reçu (enable=false)', !!(await waitFor(ovMsgs, (m) => m.type === 'geoOverlay' && m.enable === false)));

  // 5) État persistant au join d'un nouvel overlay alors que ON
  skipper.send(JSON.stringify({ type: 'geoOverlay', enable: true }));
  await waitFor(ovMsgs, (m) => m.type === 'geoOverlay' && m.enable === true);
  const { msgs: ov2Msgs } = await join('overlay');
  check('nouvel overlay reçoit modules au join', !!(await waitFor(ov2Msgs, (m) => m.type === 'modules')));
  const ov2State = await waitFor(ov2Msgs, (m) => m.type === 'geoOverlay');
  const ov2Geo = await waitFor(ov2Msgs, (m) => m.type === 'geo');
  check('nouvel overlay reçoit geoOverlay ON persisté', !!ov2State && ov2State.enable === true);
  check('nouvel overlay reçoit la geo cachée', !!ov2Geo && ov2Geo.ip === '185.214.152.245');

  // 6) Le live peut aussi couper
  live.send(JSON.stringify({ type: 'geoOverlay', enable: false }));
  check('live peut couper geoOverlay', !!(await waitFor(ov2Msgs, (m) => m.type === 'geoOverlay' && m.enable === false)));

  await new Promise((r) => setTimeout(r, 300));
  live.close(); skipper.close(); ov.close();
  setTimeout(() => process.exit(process.exitCode || 0), 200);
})();