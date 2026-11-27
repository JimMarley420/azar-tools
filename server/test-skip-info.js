require('dotenv').config();
const WebSocket = require('ws');

const SERVER = 'ws://localhost:4050';
const PASS = process.env.AZAR_PASS || 'change-me';
const ROOM = 'TEST';

let live = null;
let skipper = null;

function open(role) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(SERVER);
    ws.on('open', () => ws.send(JSON.stringify({ type: 'join', room: ROOM, role, pass: PASS })));
    ws.on('error', reject);
    ws.on('message', (d) => {
      const m = JSON.parse(d.toString());
      if (m.type === 'joined') resolve(ws);
    });
    setTimeout(() => reject(new Error('timeout ' + role)), 4000);
  });
}

(async () => {
  live = await open('live');
  skipper = await open('skipper');
  console.log('live + skipper connectés sur room', ROOM);

  const got = new Promise((resolve) => {
    live.on('message', (d) => {
      const m = JSON.parse(d.toString());
      if (m.type === 'skip') resolve(m);
    });
  });

  skipper.send(JSON.stringify({ type: 'skip' }));
  const msg = await got;
  console.log('skip relayé au live :', JSON.stringify(msg));
  const ok = msg.type === 'skip' && typeof msg.fromIp === 'string';
  console.log(ok ? 'TEST OK' : 'TEST ÉCHOUÉ');
  process.exit(ok ? 0 : 1);
})().catch((e) => { console.error('ERREUR', e.message); process.exit(1); });