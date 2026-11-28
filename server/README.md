# Azar Remote relay

The Node.js WebSocket relay connects browser hosts and Windows guests. The session protocol uses expiring invitations, per-guest permissions, reconnection and session-scoped state.

## Development

Requirements: Node.js 22 and npm.

```sh
npm ci
npm test
npm start
```

The local relay listens on port 4051. Configure `V2_ALLOWED_ORIGINS` for the extension ID before connecting a host.

## Deployment

The Dockerfile packages the session relay. Terminate TLS at the reverse proxy, forward WebSocket upgrades on `/v2`, and use `/healthz` for health checks. See the [relay protocol and configuration](v2/README.md) for the origin allowlist, resource limits, session lifecycle and optional integrations.

The older top-level server and diagnostic scripts are not part of the supported deployment. The old protocol uses a shared password and lacks the authorization boundary of the session relay. Do not expose it to untrusted clients.

## License

Original relay code is licensed under [GNU AGPL v3.0 only](../LICENSE.txt). Dependencies retain their respective licenses.
