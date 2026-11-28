# Azar Remote relay

The relay binds to loopback by default. Start local development with `npm start`. The production container listens on port 4051 on its private container network and requires explicit Chromium extension origins.

## Deployment

Build context: `server`. Dockerfile: `Dockerfile`. Container port: `4051`. Health check: `GET /healthz`. Run one replica; no persistent storage or public port mapping is required. Terminate TLS at the reverse proxy and forward WebSocket upgrades on `/v2`. Use a separate hostname from the legacy relay. Set `V2_ALLOWED_ORIGINS=chrome-extension://bkohdheeooefhmnfchndkfojinokmhjc` for the distributed unpacked extension. The clients default to `wss://relay-azar.jimmy-marley.space/v2`. The public manifest key fixes the unpacked extension ID across installations; it is not a secret or authentication credential. A browser-store distribution must confirm its assigned ID and update the allowed origin if necessary. Additional test origins can be comma-separated. Do not allow wildcard origins. Production disables the local OBS endpoint.

CircleCI promotes validated main revisions to `deploy/relay` when `AZAR_RELAY_DEPLOY_ENABLED=true` and relay build inputs have changed (or the deployment branch does not yet exist). The `azarremote-deploy` context contains `RELAY_DEPLOY_TOKEN`, a repository-scoped Contents write credential. Restrict context access to this project, main and non-SSH jobs. Coolify follows `deploy/relay` with automatic deployment enabled, never main. The branch advances only by fast-forward. Docker build and runtime smoke tests run in the server validation lane. Revert a faulty commit via main and the same validation workflow; a manual Coolify rollback is temporary and does not change the deployment branch.

Sessions remain in memory and are interrupted by replacement or restart. Protect the private pilot with an edge IP allowlist or VPN and verify WSS connectivity from both clients. Origin filtering is not authentication; do not expose the relay to unrestricted internet traffic without a separate abuse-prevention review. No TLS keys or deployment credentials belong in the image.

## Corresponding source

The container builds a source archive from an explicit allowlist of the same relay files, dependency lockfile and build instructions that it uses. It does not include historical scripts, Git metadata or environment secrets. The archive can be retrieved with GET /source (HEAD returns headers only) after setting V2_SOURCE_DOWNLOAD=true on a reviewed deployment. The route is disabled by default; do not enable it before the maintainer authorizes distribution of the reviewed source. The server license must match the root AGPL license; CircleCI checks this.

Before public deployment, verify source availability from the public service and provide a prominent source link to its users. This does not replace the separate Windows and extension corresponding-source checks.

## Wire contract

WebSocket path: `/v2`. Text JSON requests carry a caller-generated string `id` and `type`. Replies carry the same id and either `type: "result"` or `type: "error"` with a stable code. Unsolicited events have no id. Do not automatically replay commands on reconnection.

| Request type | Fields | Authority |
| --- | --- | --- |
| create | none | unjoined connection |
| join | token | unjoined connection with valid invitation |
| resume | token (resume credential) | unjoined connection with a suspended membership |
| invite | none | host |
| snapshot | none | member |
| permissions | memberId, capabilities (array of next/start/stop/message/spotify_request) | host |
| pause | paused (boolean) | host |
| revoke | memberId | host |
| command | action (next/start/stop/message/spotify_request), text for message, operation for Spotify, query for track proposals | guest with explicit capability |
| spotify_ready | ready (boolean) | host |
| spotify_decide | memberId, requestId, accept (boolean) | host |
| overlay_create | none | host |
| overlay_stop | none | host |
| overlay_cue | none | host |
| leave | none | member |

Create and join return memberId, session and resumeToken. Resume returns the original memberId and current session. The opaque resume credential is a secret scoped to one membership; keep it in protected local storage or memory, never in URLs or logs. It is reusable only after that member disconnects, and is invalidated by explicit leave, revocation, expiry or session termination. Invite returns a single-use secret token and expiresAt (Unix milliseconds). Session snapshots contain an id, paused, spotifyReady, overlayEnabled, overlayConnected and members (id, role, connected, capabilities). The server derives membership from the connection, never from a supplied sessionId or role. Guests begin with no capabilities.

Events: session (updated snapshot), command (action and memberId, host only), revoked, session_closed. A successful command reply means the relay queued an event, not that a host performed the action. The Windows guest reports relay acknowledgement only; it does not claim third-party execution.

## Boundaries

Sessions are ephemeral, single-process and expire after four hours. Unexpected transport disconnect (including socket close without a leave request) suspends membership for at most 60 seconds, bounded by session expiration. Host suspension blocks command delivery and new joins; outstanding invitations are not consumed by an offline-host rejection. Permissions and pause state remain unchanged. Resume never replaces an active socket or queues/replays missed commands. An explicit host leave ends the session immediately; an explicit guest leave removes membership immediately. Expired host suspension closes the session, and expired guest suspension frees its slot. Both development clients support automatic reconnect while open; resume credentials stay in memory. Invitations expire after five minutes or session expiry, whichever is sooner; consumed invitations cannot be reused. No global password, external API credentials, geolocation, third-party chat contents or Spotify account or track data are accepted by this endpoint. The optional private message action relays up to 240 UTF-16 code units of nonblank plain text without control characters, only to the host after an explicit per-guest grant. Limit: one message per guest every two seconds, including across resume. Pause, revocation and host disconnect block delivery. No text is stored, broadcast, replayed or injected into the Azar tab.

Default limits: 64 sessions, 128 WebSocket connections, eight guests and eight outstanding invitations per session, 8 KiB messages and 40 application requests per connection per second. Ping and pong control frames share a separate limit of ten per connection per second; excess frames close the socket with policy code 1008 and invalidate an attached host or guest membership. Normal ping payloads are echoed in pong replies. New session creation attempts share a relay-wide token bucket: a burst of eight, replenished by one token every two seconds, including across socket changes and explicit leave. Exhaustion returns the existing capacity error without affecting valid joins, resumes or active session operations. This limit does not identify individual clients or guarantee fair access under sustained abuse. A connection must create, join or resume a session within 15 seconds; after leaving or losing membership the same deadline applies again. Expired unjoined connections are closed and cannot consume invitations or create sessions. Non-browser clients have no Origin header; browser origins are denied unless explicitly configured by the embedding process. These controls are not a public internet abuse-prevention guarantee. TLS termination, edge limits, deployment, client credential storage and authorized integrations must be reviewed before exposure.

## Extension development host

From the repository root, run `node tools/package-extension.cjs` into a fresh `dist/extension-v2` directory. Load that directory in Chromium and start the local relay from the server directory:

```sh
V2_ALLOWED_ORIGINS=chrome-extension://bkohdheeooefhmnfchndkfojinokmhjc npm start
```

On Windows PowerShell, set `$env:V2_ALLOWED_ORIGINS = "chrome-extension://bkohdheeooefhmnfchndkfojinokmhjc"` before the npm command. The exact origin must be allowed; no wildcard is required. From an Azar tab, open the extension popup and select **Open session** (or **Ouvrir la session**). For local development, set the advanced server address to `ws://127.0.0.1:4051/v2` before creating a session. Create a session, generate an invitation, then explicitly grant permissions to the guest. A dedicated extension tab holds the connection and credentials in memory. Closing or reloading it loses the resume token; a brief network outage resumes the same membership while the page remains open. Navigation away from the selected tab ends control. The host reports command receipt, not confirmation of the third-party action.

The new protocol carries no partner IP, location, message scraping, audio or Spotify account data. Private guest messages are displayed only in the host workspace, with no history or third-party posting. Hosts may explicitly enable manual local speech playback in the session's advanced settings; only installed voices matching the interface language are used. Playback is never initiated by a guest and does not access the microphone, alter audio routing or send speech to the relay. Do not expose the relay publicly.

## Windows development guest

Build the WPF application with .NET 10, paste the invitation generated by the extension host into the Session page. The production endpoint is selected by default; set Settings > Advanced > Custom server to `ws://127.0.0.1:4051/v2` when testing locally. Commands are disabled unless the guest has permission, the host is connected and control is not paused. The session workspace is the default startup screen, with compact mode and an optional always-on-top setting. No credentials are saved; leaving the application discards the local session. The application uses the authenticated update flow described in [release trust and promotion](../../Installer/updates.md).

CircleCI cross-compiles the Windows application on Linux and runs the same C# session transport against a real local Node relay, including a TCP interruption test. CircleCI also publishes a self-contained win-x64 ZIP preview as a private build artifact, not a release. WPF rendering and the actual Chromium extension still require manual verification.

### Optional Spotify player

The host can connect Spotify in the active session's advanced settings. Register the displayed HTTPS redirect URI in the Spotify developer app, enter its client ID (not its secret), and authorize the playback scope. The extension requests Spotify origins and identity permission only on connection. OAuth uses PKCE and random state; tokens are held only in the host page, not sent to the relay or saved. Local play, pause, previous and next buttons require a connected account and an active, unpaused session. Pausing or ending the session, transport loss, disconnect or expiry clears the authorization locally; in-flight requests may already have reached Spotify. This does not revoke the grant in Spotify's account settings. The module does not give guests direct playback control, stream audio, inject audio into Azar or broadcast Spotify content. Actual Spotify access depends on the app's quota mode, user authorization and Premium eligibility. See https://developer.spotify.com/documentation/web-api/tutorials/code-pkce-flow and https://developer.spotify.com/documentation/web-api/concepts/redirect_uri.

When the host connects Spotify, it advertises a session-scoped readiness boolean to the relay. The host may then grant `spotify_request` individually. Guests can request play, pause, next or previous; each request is delivered only to the host, with a server-generated request ID. There is at most one pending request per guest (playback requests expire after 30 seconds), and at most one new request every five seconds per guest (including across reconnect). The host must accept or decline each request; the relay validates the current membership, permission and request ID again before returning an approved operation. The host rechecks local permission and account state before making the Spotify API call. Pending requests are cleared on permission removal, guest or host disconnect, session expiry, pause or Spotify disconnect. Readiness is reset on host suspension or pause and must be explicitly announced again. No pending request is replayed. A guest acknowledgement means the relay accepted the request, not that the host accepted it or that playback occurred. The relay receives readiness, action names, session member and request IDs, and the guest's optional search text; no OAuth tokens, account identifiers or Spotify search results are transmitted. Older clients ignore the added snapshot property; requests are not available until both host and relay support the new operation.

Guests with the same permission may also propose a track by entering a title or artist (up to 120 UTF-16 code units, no control characters). Track proposals expire after 90 seconds and share the playback request rate limit and pending slot. The query is relayed to the host only; it is not retained by the relay or replayed. Only the host can initiate a Spotify catalog search (up to five track results), select a returned track, and approve adding it to the active player's queue. Searches and queue calls use the existing local OAuth token; results and selected URI remain on the host page and are cleared when the request ends. The guest cannot trigger a Spotify request automatically or supply an arbitrary queue URI. Spotify's Premium, development-mode and distribution requirements still apply. No Spotify audio is routed or broadcast by this module. See https://developer.spotify.com/documentation/web-api/reference/search and https://developer.spotify.com/documentation/web-api/reference/add-to-queue.

### Local tab audio output

The host can explicitly select an output device in the active session's advanced settings, then apply it to the current audio/video elements of the selected Azar tab. This uses the browser's permitted output devices and `HTMLMediaElement.setSinkId`; it does not ask for microphone access, capture streams, transmit audio, route Spotify or change the local speech synthesis output. If only the default output is permitted, no additional device is unlocked by requesting microphone permissions. The choice and device labels are transient and stay within the extension/tab connection. No guest capability or relay operation is added. The host can restore the original outputs; local pause, transport loss, tab disconnect and session end request restoration. The browser must complete the asynchronous output switch; failures or unconfirmed restoration are reported, and reloading the tab discards the modified media elements. Only media elements present at activation are affected; newly created media requires a new explicit selection. No setting is restored automatically after reconnect. Use private listening outputs and do not share third-party audio without consent.

### Optional local OBS overlay

In an active, unpaused session on a local relay (`ws://127.0.0.1:4051/v2` or localhost), the host may explicitly create a browser source. Copy the private link into OBS as a browser source. The single-use credential expires after five minutes and is sent only in the WebSocket attach message, not in the HTTP request; it is separate from invitations and resume tokens. Only one read-only source can attach per session, and it receives no session data or guest messages. The host can send a small static muted-color marker for two seconds, at most once per ten seconds; there is no full-screen flash, animation or held-light mode. Reduced-motion preference suppresses the marker entirely. The host must inform affected viewers and can disable the source immediately; pause, host disconnect, session expiry or source disconnect invalidates pairing. Reloading the source requires a new link; no visual effects are replayed. A relay acknowledgement confirms delivery was queued, not that OBS rendered the marker. OBS itself and viewer display settings still require manual validation.

The v2 extension manifest loads only the dedicated session content script and audio router. Its allowlisted package does not include legacy content scripts, WebRTC hooks, cloud TTS, legacy popup or background worker, or legacy host permissions. Historical commits and artifacts are covered by the [security audit](../../docs/publication-audit.md).

On session expiry the relay notifies both host and guests with `session_closed`; the host clears its local integrations. The v2 content script accepts only the authenticated extension host port, uses no legacy network connection, and reports whether a visible enabled action button was actually clicked (not whether Azar completed the action). A paused or reconnecting session cannot forward guest commands. Local speech opt-in is reset when control is unavailable.
