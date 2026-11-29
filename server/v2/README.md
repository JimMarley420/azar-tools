# Session relay protocol

For local builds, production configuration and Coolify, see the [relay README](../README.md) and [deployment guide](https://github.com/JimMarley420/azar-tools/wiki/Self-hosting). The clients default to `wss://relay-azar.jimmy-marley.space/v2`. The CLI uses `V2_MODE`, `V2_PORT` and the comma-separated `V2_ALLOWED_ORIGINS`. Development defaults to loopback and port 4051, and accepts port `0` for an ephemeral port. Production listens on the container network at a nonzero port, requires explicit Chromium extension origins and disables the local OBS route. HTTP `GET` or `HEAD /healthz` checks process health.

## Requests and events

Open a WebSocket at `/v2`. Send text JSON with `type` and a caller-generated `id` of 1–64 ASCII letters, digits, underscores or hyphens. Replies echo the ID and have type `result` or `error` with a stable code for errors. Unsolicited events omit the ID.

| Request | Additional fields | Authority |
| --- | --- | --- |
| `create` | None | Unjoined connection |
| `join` | Invitation `token` | Unjoined connection |
| `resume` | Resume `token` | Unjoined connection with a suspended membership |
| `invite` | None | Host |
| `permissions` | `memberId`, `capabilities` | Host |
| `pause` | Boolean `paused` | Host |
| `revoke` | `memberId` | Host |
| `snapshot`, `leave` | None | Member |
| `command` | `action` and any action-specific fields below | Guest with that capability |
| `spotify_ready` | Boolean `ready` | Host |
| `spotify_decide` | `memberId`, `requestId`, Boolean `accept` | Host |
| `overlay_create`, `overlay_stop`, `overlay_cue` | None | Host with local overlay |

Guests start with no capabilities. The relay derives membership and role from the socket. Supported capabilities and command actions are `next`, `start`, `stop`, `country`, `message` and `spotify_request`.

- For `country`, send an allowlisted `country` selection from [the server’s country list](server.cjs). The value changes the Azar filter in the host tab.
- For `message`, send nonblank `text` of up to 240 UTF-16 code units, without control characters. One message per guest is allowed every two seconds across reconnects. The relay delivers the message to the host workspace without storing or replaying it.
- For `spotify_request`, send `operation` of `play`, `pause`, `next`, `previous` or `track`. A track request also includes a nonblank `query` of up to 120 UTF-16 code units, without control characters. Requests require readiness and a per-guest grant. Each guest may have one pending request and submit at most one every five seconds. Playback requests expire after 30 seconds, and track requests after 90 seconds. The host decides each request. The relay rechecks readiness, permission, membership and request ID before returning an approved operation. Pause, disconnect, revocation and expiry clear applicable requests. Spotify credentials, search results and API calls stay in the host client.

Create and join return `memberId`, `session` and `resumeToken`. Resume returns the original `memberId` and current `session`. Invite returns a single-use `token` and `expiresAt` in Unix milliseconds. Snapshots give the session ID, paused state, Spotify readiness, overlay state and members with ID, role, connection state and capabilities. Server events include `session`, host-only `command`, `revoked` and `session_closed`. A successful command reply acknowledges acceptance by the relay. The host still needs to carry out the action in the browser or authorize the Spotify operation.

## Session lifecycle and limits

| Limit | Default |
| --- | --- |
| Session lifetime | 4 hours |
| Invitation lifetime | 5 minutes or session expiry, whichever comes first |
| Resume window | Up to 60 seconds within the session lifetime |
| Sessions / WebSocket connections | 64 / 128 |
| Guests / unused invitations per session | 8 / 8 |
| Message size | 8 KiB |
| Application requests per connection | 40 per second |
| Ping and pong control frames combined | 10 per second |
| Admission deadline | 15 seconds to create, join or resume |
| Relay-wide session creation | Burst of 8, refilling one token every 2 seconds |

Sessions and credentials are in memory. A transport disconnect suspends membership without accepting commands for an offline host or consuming an otherwise valid invitation on an offline-host rejection. Resume requires the original credential and a suspended membership. It cannot replace an active socket or replay prior commands. Explicit leave, revocation, expiry and termination invalidate the applicable credentials. Host leave or expired host suspension closes the session. A guest who leaves, is revoked or times out frees a guest slot.

Admission limits apply again when a connection loses membership. A ping/pong limit violation closes the socket with policy code 1008 and invalidates an attached membership. Session-creation throttling is shared across sockets and only limits creation attempts. Browser origins need an explicit allowlist. Non-browser clients can connect without an Origin header. See [deployment safeguards](https://github.com/JimMarley420/azar-tools/wiki/Self-hosting#relay-container).

## Local integrations

Development mode exposes `/v2/overlay` on loopback for the local OBS source. The host creates one short-lived, single-use pairing credential. Its five-minute lifetime is bounded by the session. The credential is sent in the WebSocket attach message. One read-only source can attach, and the source receives cues without session data or guest messages. A cue requests a two-second marker, at most once every ten seconds, with reduced-motion handling in the renderer. Reloading requires a new pairing. Pause, host disconnect, source disconnect and expiry invalidate the old pairing.

Tab audio routing and local speech act in the extension or selected tab. They add no relay operations. See [Integrations](https://github.com/JimMarley420/azar-tools/wiki/Integrations) for use and [Privacy and security](https://github.com/JimMarley420/azar-tools/wiki/Privacy-and-security) for data handling.
