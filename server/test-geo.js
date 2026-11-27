const WebSocket = require('ws');
const PASS = process.env.AZAR_PASS;
if (!PASS) { console.error('AZAR_PASS requis'); process.exit(1); }
const ROOM = 'GTE' + Math.floor(Math.random() * 10000);
const URL = process.env.WS_URL || 'wss://azar.multichat.cloud';

function join(role) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(URL);
    const timer = setTimeout(() => reject(new Error('timeout ' + role)), 8000);
    ws.on('open', () => ws.send(JSON.stringify({ type: 'join', room: ROOM, role, pass: PASS })));
    ws.on('message', (d) => {
      const m = JSON.parse(d.toString());
      if (m.type === 'joined') { clearTimeout(timer); resolve({ ws, m }); }
    });
    ws.on('error', reject);
  });
}

(async () => {
  const { ws: live } = await join('live');
  const { ws: skipper } = await join('skipper');
  const geo = { status: 'success', country: 'Switzerland', countryCode: 'CH', city: 'Zurich' };
  let got = null, gotJoin = null;
  skipper.on('message', (d) => {
    const m = JSON.parse(d.toString());
    if (m.type === 'geo') got = m;
  });
  live.send(JSON.stringify({ type: 'notifyGeo', ip: '185.214.152.245', geo }));
  await new Promise((r) => setTimeout(r, 700));
  if (got && got.ip === '185.214.152.245' && got.geo.city === 'Zurich') {
    console.log('TEST OK: skipper a reçu', JSON.stringify(got));
  } else {
    console.error('TEST KO: got=' + JSON.stringify(got) + ' joinCache=' + JSON.stringify(gotJoin));
    process.exitCode = 1;
  }
  // Le cache doit être renvoyé à un 2e skipper au join
  const { ws: skipper2 } = await join('skipper');
  skipper2.on('message', (d) => {
    const m = JSON.parse(d.toString());
    if (m.type === 'geo') { gotJoin = m; console.log('TEST OK cache au 2e join:', JSON.stringify(m)); skipper2.close(); }
  });
  setTimeout(() => { if (!gotJoin) { console.error('TEST KO: cache non renvoyé au join'); process.exitCode = 1; }
    live.close(); skipper.close(); process.exit(); }, 1500);
})();