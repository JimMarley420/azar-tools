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

See [the client release plan](https://github.com/JimMarley420/azar-tools/blob/main/docs/v2-plan.md). The legacy protocol remains unchanged in this phase. The next phase must introduce independent session ownership, invitations, explicit capabilities, bounded resource usage and strict session isolation before public deployment. Review licensing and third-party permissions before publication.

The current implementation is not a public API contract.

## v2 development relay

The separate loopback-only relay is available via `npm run start:v2`. See [the v2 protocol](v2/README.md) for its implemented contract. The extension has an opt-in development host page; the Windows client still uses the legacy protocol.
