# v2 development relay

The v2 relay is separate from the legacy server. It binds to loopback only, defaults to port 4051, and has no production deployment configuration. Start it with `npm run start:v2`. The original clients still support the legacy protocol; the extension also has a separate development host page.

## Wire contract

WebSocket path: `/v2`. Text JSON requests carry a caller-generated string `id` and `type`. Replies carry the same id and either `type: "result"` or `type: "error"` with a stable code. Unsolicited events have no id. Do not automatically replay commands on reconnection.

| Request type | Fields | Authority |
| --- | --- | --- |
| create | none | unjoined connection |
| join | token | unjoined connection with valid invitation |
| resume | token (resume credential) | unjoined connection with a suspended membership |
| invite | none | host |
| snapshot | none | member |
| permissions | memberId, capabilities (array of next/start/stop) | host |
| pause | paused (boolean) | host |
| revoke | memberId | host |
| command | action (next/start/stop) | guest with explicit capability |
| leave | none | member |

Create and join return memberId, session and resumeToken. Resume returns the original memberId and current session. The opaque resume credential is a secret scoped to one membership; keep it in protected local storage or memory, never in URLs or logs. It is reusable only after that member disconnects, and is invalidated by explicit leave, revocation, expiry or session termination. Invite returns a single-use secret token and expiresAt (Unix milliseconds). Session snapshots contain an id, paused and members (id, role, connected, capabilities). The server derives membership from the connection, never from a supplied sessionId or role. Guests begin with no capabilities.

Events: session (updated snapshot), command (action and memberId, host only), revoked, session_closed. A successful command reply means the relay queued an event, not that a host performed the action. Host execution and confirmation belong to client migration.

## Boundaries

Sessions are ephemeral, single-process and expire after four hours. Unexpected transport disconnect (including socket close without a leave request) suspends membership for at most 60 seconds, bounded by session expiration. Host suspension blocks command delivery and new joins; outstanding invitations are not consumed by an offline-host rejection. Permissions and pause state remain unchanged. Resume never replaces an active socket or queues/replays missed commands. An explicit host leave ends the session immediately; an explicit guest leave removes membership immediately. Expired host suspension closes the session, and expired guest suspension frees its slot. The extension development host page supports automatic reconnect; the Windows client migration remains pending. Invitations expire after five minutes or session expiry, whichever is sooner; consumed invitations cannot be reused. No global password, external API credentials, geolocation, chat contents or Spotify data are accepted by this endpoint.

Development defaults: 64 sessions, 128 WebSocket connections, eight guests and eight outstanding invitations per session, 8 KiB messages and 40 requests per connection per second. Non-browser clients have no Origin header; browser origins are denied unless explicitly configured by the embedding process. These controls are not a public internet abuse-prevention guarantee. TLS termination, edge limits, deployment, client credential storage and authorized integrations must be reviewed before exposure.

## Extension development host

Load the unpacked extension in Chromium, copy its extension ID, and start the local relay from the server directory:

```sh
V2_ALLOWED_ORIGINS=chrome-extension://YOUR_EXTENSION_ID npm run start:v2
```

On Windows PowerShell, set `$env:V2_ALLOWED_ORIGINS = "chrome-extension://YOUR_EXTENSION_ID"` before the npm command. The exact origin must be allowed; no wildcard is required. From an Azar tab, open the extension popup and select **Session v2 (développement)**. Disable legacy control first. Create a session, generate an invitation, then explicitly grant permissions to the guest. A dedicated extension tab holds the connection and credentials in memory. Closing or reloading it loses the resume token; a brief network outage resumes the same membership while the page remains open. Navigation away from the selected tab ends control. The host reports command receipt, not confirmation of the third-party action.

The new protocol carries no partner IP, location, message scraping, audio or Spotify data. Do not expose the relay publicly.
