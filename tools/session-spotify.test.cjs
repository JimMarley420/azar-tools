const { test } = require('node:test');
const assert = require('node:assert/strict');
const { webcrypto, createHash } = require('node:crypto');
const { SpotifySession } = require('../extension/session-spotify.js');
const clientId = 'a'.repeat(32);
const redirect = 'https://test.chromiumapp.org/spotify';
function setup({ deny = false, wrongState = false, delayed = false, searchResults = [] } = {}) {
  const requests = [];
  let authorization, finish, signalStarted;
  const started = new Promise(resolve => { signalStarted = resolve; });
  const browser = {
    runtime: { id: 'test' },
    permissions: { async request(value) {
      assert.deepEqual(value.permissions, ['identity']);
      assert.deepEqual(value.origins, ['https://accounts.spotify.com/*', 'https://api.spotify.com/*']);
      return !deny;
    } },
    identity: {
      getRedirectURL: () => redirect,
      async launchWebAuthFlow({ url, interactive }) {
        assert.equal(interactive, true);
        authorization = new URL(url);
        const state = wrongState ? 'invalid' : authorization.searchParams.get('state');
        const response = redirect + '?code=valid&state=' + state;
        return delayed ? new Promise(resolve => { finish = () => resolve(response); signalStarted(); }) : response;
      },
    },
  };
  let now = 0, status = 204;
  const transport = async (url, options) => {
    requests.push({ url, options });
    if (url.endsWith('/api/token')) {
      const verifier = options.body.get('code_verifier');
      assert.equal(createHash('sha256').update(verifier).digest('base64url'), authorization.searchParams.get('code_challenge'));
      assert.equal(options.body.get('client_id'), clientId);
      assert.equal(options.body.get('redirect_uri'), redirect);
      assert.equal(options.body.get('grant_type'), 'authorization_code');
      assert.equal(options.body.has('client_secret'), false);
      return { ok: true, json: async () => ({ access_token: 'local-token', token_type: 'Bearer', expires_in: 60, scope: 'user-modify-playback-state' }) };
    }
    if (url.startsWith('https://api.spotify.com/v1/search?') && status === 204)
      return { ok: true, status: 200, json: async () => ({ tracks: { items: searchResults } }) };
    return { ok: status === 204, status };
  };
  const client = new SpotifySession({ browser, transport, random: webcrypto, clock: () => now });
  return { client, requests, started, get auth() { return authorization; }, get finish() { return finish; }, expire: () => { now = 61000; }, status: s => { status = s; } };
}
test('Spotify PKCE binds the callback and sends a minimal scoped token only to Spotify', async () => {
  const f = setup();
  await assert.rejects(f.client.command('play'), /spotify_expired/);
  await f.client.connect(clientId);
  assert.equal(f.client.connected, true);
  assert.equal(f.auth.origin, 'https://accounts.spotify.com');
  assert.equal(f.auth.searchParams.get('scope'), 'user-modify-playback-state');
  assert.equal(f.auth.searchParams.get('code_challenge_method'), 'S256');
  await f.client.command('play');
  assert.equal(f.requests[1].url, 'https://api.spotify.com/v1/me/player/play');
  assert.equal(f.requests[1].options.method, 'PUT');
  assert.equal(f.requests[1].options.headers.Authorization, 'Bearer local-token');
  await f.client.command('next');
  assert.equal(f.requests[2].options.method, 'POST');
  await assert.rejects(f.client.command('https://evil.test'), /spotify_action/);
  f.status(429);
  await assert.rejects(f.client.command('pause'), /spotify_rate/);
  assert.equal(f.requests.length, 4);
  f.expire();
  await assert.rejects(f.client.command('play'), /spotify_expired/);
  assert.equal(f.requests.length, 4);
});
test('denied permissions and mismatched OAuth state never exchange a code', async () => {
  for (const options of [{ deny: true }, { wrongState: true }]) {
    const f = setup(options);
    await assert.rejects(f.client.connect(clientId), /spotify_(permission|redirect)/);
    assert.equal(f.requests.length, 0);
    assert.equal(f.client.connected, false);
  }
});
test('disconnect during OAuth invalidates the pending callback and prevents token exchange', async () => {
  const f = setup({ delayed: true });
  const pending = f.client.connect(clientId);
  await Promise.race([f.started, pending.then(() => { throw new Error('OAuth should be pending'); })]);
  f.client.disconnect();
  f.finish();
  await assert.rejects(pending, /spotify_cancelled/);
  assert.equal(f.requests.length, 0);
  assert.equal(f.client.connected, false);
});
test('401 clears the token and does not retry a playback operation', async () => {
  const f = setup();
  await f.client.connect(clientId);
  f.status(401);
  await assert.rejects(f.client.command('next'), /spotify_expired/);
  assert.equal(f.client.connected, false);
  assert.equal(f.requests.length, 2);
});

test('search is bounded to tracks and queue accepts only a valid Spotify track URI', async () => {
  const uri = 'spotify:track:' + 'a'.repeat(22);
  const f = setup({ searchResults: [
    { uri, name: 'Song', artists: [{ name: 'Artist' }] },
    { uri: 'https://evil.test', name: 'Invalid', artists: [] },
    { uri, name: 'Unavailable', artists: [], is_playable: false },
  ] });
  await f.client.connect(clientId);
  await assert.rejects(f.client.searchTracks(' '), /spotify_query/);
  const results = await f.client.searchTracks('A & B');
  assert.deepEqual(results, [{ uri, name: 'Song', artists: 'Artist' }]);
  const search = new URL(f.requests[1].url);
  assert.equal(search.origin, 'https://api.spotify.com');
  assert.equal(search.pathname, '/v1/search');
  assert.equal(search.searchParams.get('q'), 'A & B');
  assert.equal(search.searchParams.get('type'), 'track');
  assert.equal(search.searchParams.get('limit'), '5');
  assert.equal(f.requests[1].options.method, 'GET');
  assert.equal(f.requests.length, 2);
  await assert.rejects(f.client.queueTrack('spotify:episode:' + 'a'.repeat(22)), /spotify_action/);
  await f.client.queueTrack(uri);
  const queue = new URL(f.requests[2].url);
  assert.equal(queue.pathname, '/v1/me/player/queue');
  assert.equal(queue.searchParams.get('uri'), uri);
  assert.equal(f.requests[2].options.method, 'POST');
  f.status(429);
  await assert.rejects(f.client.searchTracks('song'), /spotify_rate/);
  assert.equal(f.requests.length, 4);
  f.client.disconnect();
  await assert.rejects(f.client.queueTrack(uri), /spotify_expired/);
  assert.equal(f.requests.length, 4);
});
