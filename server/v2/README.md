# v2 development relay

The v2 relay is separate from the legacy server. It binds to loopback only, defaults to port 4051, and has no production deployment configuration. Start it with `npm run start:v2`. The current Windows client and extension still speak the legacy protocol.

## Wire contract

WebSocket path: `/v2`. Text JSON requests carry a caller-generated string `id` and `type`. Replies carry the same id and either `type: "result"` or `type: "error"` with a stable code. Unsolicited events have no id. Do not automatically replay commands on reconnection.

| Request type | Fields | Authority |
| --- | --- | --- |
| create | none | unjoined connection |
| join | token | unjoined connection with valid invitation |
| invite | none | host |
| snapshot | none | member |
| permissions | memberId, capabilities (array of next/start/stop) | host |
| pause | paused (boolean) | host |
| revoke | memberId | host |
| command | action (next/start/stop) | guest with explicit capability |
| leave | none | member |

Create and join return memberId and session. Invite returns a single-use secret token and expiresAt (Unix milliseconds). Session snapshots contain an id, paused and members (id, role, capabilities). The server derives membership from the connection, never from a supplied sessionId or role. Guests begin with no capabilities.

Events: session (updated snapshot), command (action and memberId, host only), revoked, session_closed. A successful command reply means the relay queued an event, not that a host performed the action. Host execution and confirmation belong to client migration.

## Boundaries

Sessions are ephemeral, single-process and expire after four hours. Host disconnect ends the session; guest disconnect removes membership. Reconnect/resume and client migration are not implemented yet. Invitations expire after five minutes or session expiry, whichever is sooner; consumed invitations cannot be reused. No global password, external API credentials, geolocation, chat contents or Spotify data are accepted by this endpoint.

Development defaults: 64 sessions, 128 WebSocket connections, eight guests and eight outstanding invitations per session, 8 KiB messages and 40 requests per connection per second. Non-browser clients have no Origin header; browser origins are denied unless explicitly configured by the embedding process. These controls are not a public internet abuse-prevention guarantee. TLS termination, edge limits, deployment, authentication recovery and authorized integrations must be reviewed before exposure.
