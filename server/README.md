# Azar Remote Server

Node.js WebSocket relay for the Windows client, Chromium extension and OBS browser sources.

**Private legacy service.** Do not expose an instance to untrusted users or distribute it publicly before the v2 security and privacy gates are met. The current server uses a shared password and a single Spotify account; room membership is not a sufficient security boundary.

## Local development

Node.js 22 and npm are used by the validation pipeline.

```sh
npm ci
npm test
```

For local manual development, create a local `.env` from `.env.example`, set a strong unique `AZAR_PASS`, disable the Discord webhook, and leave optional service credentials blank. Run `npm run start:local` on an isolated development machine. The default port is 4050. Do not forward it to the internet.

`npm start` is the legacy PM2 deployment command and requires PM2 to be installed separately. TLS is terminated by the existing reverse proxy, not by Node.js. Production credentials and certificates must never enter Git.

## Validation

`npm test` starts a separate local server on an ephemeral port using a generated test password and no configured external credentials. The foundation tests cover successful and rejected joins and room-local module state. They do not establish that the legacy protocol is secure.

The older top-level `test-*.js` scripts are manual diagnostics; some target the hosted service. They are deliberately excluded from automated CI.

## v2 migration

See [the client release plan](https://github.com/JimMarley420/azar-tools/blob/main/docs/v2-plan.md). The legacy protocol is retained for private maintenance. The separate v2 relay implements session ownership, invitations, capabilities and resource limits; public deployment remains blocked pending licensing, platform authorization and publication review.

The current implementation is not a public API contract.

## v2 development relay

The separate loopback-only relay is available via `npm run start:v2`. See [the v2 protocol](v2/README.md) for its implemented contract. The extension package and Windows distribution target the v2 session workflow. Legacy server files remain in the private repository; they are not a public deployment target.
