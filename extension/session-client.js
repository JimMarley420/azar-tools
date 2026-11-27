/* Browser-compatible v2 session transport. No credentials are persisted. */
(function (root) {
  class SessionClient {
    constructor({ url, Socket = WebSocket, onState = () => {}, onCommand = () => {} }) {
      const endpoint = new URL(url);
      if (endpoint.pathname !== '/v2' || endpoint.username || endpoint.password ||
          endpoint.search || endpoint.hash ||
          !(endpoint.protocol === 'wss:' || (endpoint.protocol === 'ws:' && ['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname)))) {
        throw new Error('invalid_endpoint');
      }
      this.url = endpoint.href;
      this.Socket = Socket;
      this.onState = onState;
      this.onCommand = onCommand;
      this.socket = null;
      this.pending = new Map();
      this.sequence = 0;
      this.state = 'idle';
      this.session = null;
      this.memberId = null;
      this.resumeToken = null;
      this.retryTimer = null;
      this.retryUntil = 0;
      this.attempt = 0;
    }

    publish(state, error = null) {
      this.state = state;
      this.onState({ state, error, session: this.session, memberId: this.memberId });
    }

    async start(type, token) {
      if (this.state !== 'idle') throw new Error('already_started');
      if (!['create', 'join'].includes(type)) throw new Error('invalid_operation');
      this.publish('connecting');
      try {
        await this.open(type, type === 'join' ? { token } : {});
      } catch (error) {
        this.stop(error.message);
        throw error;
      }
    }

    async open(type, payload) {
      const socket = new this.Socket(this.url);
      this.socket = socket;
      // The close handler owns transport failure and pending-request cleanup.
      socket.addEventListener('error', () => {});
      socket.addEventListener('message', event => {
        if (this.socket === socket) this.receive(event.data);
      });
      socket.addEventListener('close', () => {
        if (this.socket !== socket) return;
        this.socket = null;
        this.rejectPending('disconnected');
        if (this.resumeToken) this.scheduleResume();
        else this.stop('disconnected');
      });
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => finish(new Error('connect_timeout')), 5000);
        const opened = () => finish();
        const failed = () => finish(new Error('connection_failed'));
        function finish(error) {
          clearTimeout(timer);
          socket.removeEventListener('open', opened);
          socket.removeEventListener('close', failed);
          socket.removeEventListener('error', failed);
          if (error) reject(error); else resolve();
        }
        socket.addEventListener('open', opened);
        socket.addEventListener('close', failed);
        socket.addEventListener('error', failed);
      });
      if (this.socket !== socket) throw new Error('disconnected');
      const result = await this.request(type, payload);
      if (this.socket !== socket) throw new Error('disconnected');
      this.resumeToken = result.resumeToken || this.resumeToken;
      this.memberId = result.memberId;
      this.session = result.session;
      this.attempt = 0;
      this.retryUntil = 0;
      this.publish('active');
    }

    request(type, payload = {}) {
      if (this.socket?.readyState !== 1) return Promise.reject(new Error('disconnected'));
      if (this.pending.size >= 16) return Promise.reject(new Error('busy'));
      const id = String(++this.sequence);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new Error('request_timeout'));
        }, 5000);
        this.pending.set(id, { resolve, reject, timer });
        try { this.socket.send(JSON.stringify({ ...payload, type, id })); }
        catch (error) {
          clearTimeout(timer);
          this.pending.delete(id);
          reject(error);
        }
      });
    }

    receive(raw) {
      let msg;
      try { msg = JSON.parse(raw); } catch { this.stop('invalid_message'); return; }
      if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
        this.stop('invalid_message');
        return;
      }
      if (msg.id && this.pending.has(msg.id)) {
        const pending = this.pending.get(msg.id);
        clearTimeout(pending.timer);
        this.pending.delete(msg.id);
        if (msg.type === 'result') pending.resolve(msg);
        else pending.reject(new Error(msg.code || 'invalid_response'));
        return;
      }
      if (msg.type === 'revoked' || msg.type === 'session_closed') {
        this.stop(msg.type);
      } else if (this.state === 'active' && msg.type === 'session' && msg.session?.id === this.session?.id) {
        this.session = msg.session;
        this.publish('active');
      } else if (this.state === 'active' && msg.type === 'command') {
        this.onCommand(msg);
      }
    }

    scheduleResume() {
      if (this.retryTimer !== null || !this.resumeToken) return;
      if (!this.retryUntil) this.retryUntil = Date.now() + 55000;
      const remaining = this.retryUntil - Date.now();
      if (remaining <= 0) { this.stop('resume_expired'); return; }
      this.publish('reconnecting');
      const delay = Math.min(remaining, 500 + Math.random() * Math.min(8000, 500 * 2 ** this.attempt++));
      this.retryTimer = setTimeout(async () => {
        this.retryTimer = null;
        const token = this.resumeToken;
        if (!token) return;
        if (Date.now() >= this.retryUntil) { this.stop('resume_expired'); return; }
        try { await this.open('resume', { token }); }
        catch (error) {
          if (this.resumeToken !== token) return;
          // The previous socket may still be considered active by the relay.
          // Retry within the original deadline; never create a new membership.
          const failed = this.socket;
          this.socket = null;
          failed?.close();
          this.rejectPending('disconnected');
          this.scheduleResume();
        }
      }, delay);
    }

    rejectPending(code) {
      for (const item of this.pending.values()) {
        clearTimeout(item.timer);
        item.reject(new Error(code));
      }
      this.pending.clear();
    }

    async leave() {
      try {
        if (this.state === 'active') await this.request('leave');
      } finally { this.stop(); }
    }

    stop(error = null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
      const socket = this.socket;
      this.socket = null;
      this.resumeToken = null;
      this.memberId = null;
      this.session = null;
      this.retryUntil = 0;
      this.attempt = 0;
      this.rejectPending('disconnected');
      socket?.close();
      this.publish('idle', error);
    }
  }

  if (typeof module === 'object' && module.exports) module.exports = { SessionClient };
  else root.SessionClient = SessionClient;
})(globalThis);
