/* Host-only Spotify authorization. Credentials never leave this extension page. */
(function (root) {
  const scope = 'user-modify-playback-state';
  const origins = ['https://accounts.spotify.com/*', 'https://api.spotify.com/*'];
  const actions = { play: ['PUT', 'play'], pause: ['PUT', 'pause'], next: ['POST', 'next'], previous: ['POST', 'previous'] };
  const trackUri = /^spotify:track:[a-zA-Z0-9]{22}$/;
  const base64url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

  class SpotifySession {
    #token = null;
    #expiry = 0;
    #operation = null;
    constructor({ browser = chrome, transport = fetch, random = crypto, clock = Date.now } = {}) {
      this.browser = browser;
      this.transport = transport;
      this.random = random;
      this.clock = clock;
    }

    get connected() { return !!this.#token && this.clock() < this.#expiry; }
    get busy() { return this.#operation !== null; }
    get expiresAt() { return this.#expiry; }
    get redirectUri() { return 'https://' + this.browser.runtime.id + '.chromiumapp.org/spotify'; }

    disconnect() {
      this.#token = null;
      this.#expiry = 0;
      this.#operation?.abort();
    }

    async connect(clientId) {
      if (this.busy) throw new Error('spotify_busy');
      if (!/^[a-f0-9]{32}$/i.test(clientId)) throw new Error('spotify_client');
      this.disconnect();
      const operation = new AbortController();
      this.#operation = operation;
      const check = () => {
        if (operation.signal.aborted) throw new Error('spotify_cancelled');
      };
      try {
        // Request permissions from the direct user gesture, before awaiting crypto or network work.
        if (!await this.browser.permissions.request({ permissions: ['identity'], origins })) throw new Error('spotify_permission');
        check();
        const redirect = this.browser.identity.getRedirectURL('spotify');
        if (redirect !== this.redirectUri) throw new Error('spotify_redirect');
        const verifier = base64url(this.random.getRandomValues(new Uint8Array(32)));
        const state = base64url(this.random.getRandomValues(new Uint8Array(32)));
        const challenge = base64url(new Uint8Array(await this.random.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
        check();
        const auth = new URL('https://accounts.spotify.com/authorize');
        auth.search = new URLSearchParams({ client_id: clientId, response_type: 'code', redirect_uri: redirect,
          scope, state, code_challenge_method: 'S256', code_challenge: challenge });
        const result = await this.browser.identity.launchWebAuthFlow({ url: auth.href, interactive: true });
        check();
        const callback = new URL(result);
        if (callback.origin + callback.pathname !== redirect || callback.hash ||
            callback.searchParams.getAll('state').length !== 1 || callback.searchParams.get('state') !== state ||
            callback.searchParams.has('error') || callback.searchParams.getAll('code').length !== 1 ||
            !callback.searchParams.get('code')) throw new Error('spotify_redirect');
        const response = await this.transport('https://accounts.spotify.com/api/token', {
          method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ grant_type: 'authorization_code', client_id: clientId,
            code: callback.searchParams.get('code'), redirect_uri: redirect, code_verifier: verifier }),
          redirect: 'error', credentials: 'omit', cache: 'no-store',
          signal: AbortSignal.any([operation.signal, AbortSignal.timeout(10000)]),
        });
        check();
        if (!response.ok) throw new Error('spotify_auth');
        const data = await response.json();
        check();
        if (typeof data.access_token !== 'string' || !data.access_token || data.token_type?.toLowerCase() !== 'bearer' ||
            !Number.isFinite(data.expires_in) || data.expires_in <= 0 ||
            typeof data.scope !== 'string' || !data.scope.split(' ').includes(scope)) throw new Error('spotify_auth');
        this.#token = data.access_token;
        this.#expiry = this.clock() + Math.min(data.expires_in, 3600) * 1000;
      } finally {
        this.#operation = null;
      }
    }

    async command(action) {
      if (!Object.hasOwn(actions, action)) throw new Error('spotify_action');
      const [method, path] = actions[action];
      await this.#request(method, '/me/player/' + path);
    }

    async searchTracks(query) {
      if (typeof query !== 'string' || query.length > 120 || !query.trim() ||
          /[\x00-\x1f\x7f-\x9f]/.test(query)) throw new Error('spotify_query');
      const params = new URLSearchParams({ q: query.trim(), type: 'track', limit: '5' });
      const data = await this.#request('GET', '/search?' + params, true);
      if (!Array.isArray(data?.tracks?.items)) throw new Error('spotify_failed');
      return data.tracks.items.slice(0, 5).filter(item => item && typeof item.uri === 'string' && trackUri.test(item.uri) &&
        typeof item.name === 'string' && Array.isArray(item.artists) &&
        item.artists.every(artist => typeof artist?.name === 'string') &&
        item.is_local !== true && item.is_playable !== false).map(item => ({
          uri: item.uri, name: item.name, artists: item.artists.map(artist => artist.name).join(', '),
        }));
    }

    async queueTrack(uri) {
      if (typeof uri !== 'string' || !trackUri.test(uri)) throw new Error('spotify_action');
      await this.#request('POST', '/me/player/queue?' + new URLSearchParams({ uri }));
    }

    async #request(method, path, json = false) {
      if (!this.connected) { this.disconnect(); throw new Error('spotify_expired'); }
      if (this.busy) throw new Error('spotify_busy');
      const operation = new AbortController();
      this.#operation = operation;
      try {
        const response = await this.transport('https://api.spotify.com/v1' + path, {
          method, headers: { Authorization: 'Bearer ' + this.#token },
          redirect: 'error', credentials: 'omit', cache: 'no-store',
          signal: AbortSignal.any([operation.signal, AbortSignal.timeout(10000)]),
        });
        if (operation.signal.aborted) throw new Error('spotify_cancelled');
        if (response.status === 401) { this.disconnect(); throw new Error('spotify_expired'); }
        if (response.status === 403) throw new Error('spotify_forbidden');
        if (response.status === 404) throw new Error('spotify_device');
        if (response.status === 429) throw new Error('spotify_rate');
        if (!response.ok) throw new Error('spotify_failed');
        if (json) {
          const data = await response.json();
          if (operation.signal.aborted) throw new Error('spotify_cancelled');
          if (!this.connected) throw new Error('spotify_expired');
          return data;
        }
      } finally { this.#operation = null; }
    }
  }
  if (typeof module === 'object' && module.exports) module.exports = { SpotifySession };
  else root.SpotifySession = SpotifySession;
})(globalThis);
