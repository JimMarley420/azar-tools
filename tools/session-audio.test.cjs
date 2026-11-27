const { test } = require('node:test');
const assert = require('node:assert/strict');
const { SessionAudioRouter } = require('../extension/session-audio.js');
const devices = { async enumerateDevices() { return [
  { kind: 'audioinput', deviceId: 'mic', label: 'Microphone' },
  { kind: 'audiooutput', deviceId: 'default', label: 'Default' },
  { kind: 'audiooutput', deviceId: 'headset', label: 'Headset' },
  { kind: 'audiooutput', deviceId: 'hidden', label: '' },
]; }, getUserMedia() { throw Error('Microphone access forbidden'); } };
function media(sinkId = '') {
  return { sinkId, isConnected: true, async setSinkId(id) { this.sinkId = id; } };
}
test('only permitted output devices are listed and current elements restore their own original sinks', async () => {
  const a = media(), b = media('original');
  const router = new SessionAudioRouter({ mediaDevices: devices, elements: () => [a, b] });
  assert.deepEqual(await router.outputs(), [{ id: '', label: '' }, { id: 'headset', label: 'Headset' }]);
  await assert.rejects(router.route('mic'), /audio_output/);
  assert.equal(await router.route('headset'), 2);
  assert.equal(a.sinkId, 'headset');
  assert.equal(b.sinkId, 'headset');
  await assert.rejects(router.route(''), /audio_busy/);
  await router.stop();
  assert.equal(a.sinkId, '');
  assert.equal(b.sinkId, 'original');
});
test('failed output switch rolls back earlier media and never falls back silently', async () => {
  const a = media(), b = media();
  b.setSinkId = async () => { throw Error('Not allowed'); };
  const router = new SessionAudioRouter({ mediaDevices: devices, elements: () => [a, b] });
  await assert.rejects(router.route('headset'), /Not allowed/);
  assert.equal(a.sinkId, '');
  assert.equal(b.sinkId, '');
  await router.stop();
});
test('stop during an asynchronous output switch restores it and does not route subsequent media', async () => {
  const a = media(), b = media();
  let release, entered;
  const started = new Promise(resolve => { entered = resolve; });
  a.setSinkId = async id => {
    if (id === 'headset') await new Promise(resolve => { release = resolve; entered(); });
    a.sinkId = id;
  };
  const router = new SessionAudioRouter({ mediaDevices: devices, elements: () => [a, b] });
  const route = router.route('headset');
  const rejected = assert.rejects(route, /audio_cancelled/);
  await started;
  const stop = router.stop();
  release();
  await rejected;
  await stop;
  assert.equal(a.sinkId, '');
  assert.equal(b.sinkId, '');
});
test('restoration preserves external changes and reports failures so they can be retried', async () => {
  const a = media(), b = media();
  const router = new SessionAudioRouter({ mediaDevices: devices, elements: () => [a, b] });
  await router.route('headset');
  a.sinkId = 'external';
  let fail = true;
  b.setSinkId = async id => { if (fail) throw Error('Denied'); b.sinkId = id; };
  await assert.rejects(router.stop(), /audio_restore_failed/);
  fail = false;
  await router.stop();
  assert.equal(a.sinkId, 'external');
  assert.equal(b.sinkId, '');
});

test('unsupported media, no media and denied enumeration never change an output', async () => {
  const a = media();
  for (const elements of [() => [], () => [a, { isConnected: true, sinkId: '' }]]) {
    const router = new SessionAudioRouter({ mediaDevices: devices, elements });
    await assert.rejects(router.route('headset'), /audio_(no_media|unsupported)/);
    assert.equal(a.sinkId, '');
  }
  const router = new SessionAudioRouter({ mediaDevices: { enumerateDevices: async () => { throw Error('Denied'); } }, elements: () => [a] });
  await assert.rejects(router.route('headset'), /Denied/);
  assert.equal(a.sinkId, '');
});
