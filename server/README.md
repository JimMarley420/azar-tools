# Azar Remote relay

The Node.js WebSocket relay connects browser hosts and Windows guests. Its session protocol uses expiring invitations, per-guest permissions, reconnection and in-memory session state.

Run `npm ci --prefix server` and `npm start --prefix server` from the repository root. Local development uses port 4051. Set `V2_ALLOWED_ORIGINS` to include the unpacked extension’s origin before connecting a host. See the [local development workflow](https://github.com/JimMarley420/azar-tools/wiki/Development#local-session) for setup and test commands.

The Dockerfile runs the session relay in production mode. The [deployment guide](https://github.com/JimMarley420/azar-tools/wiki/Self-hosting#relay-container) covers port 4051, TLS termination, WebSocket upgrades on `/v2`, health checks on `/healthz` and Coolify. The [wire reference](v2/README.md) covers requests, permissions and limits.

Original relay code is licensed under [GNU AGPL v3.0 only](../LICENSE.txt). Dependencies retain their respective licenses.
