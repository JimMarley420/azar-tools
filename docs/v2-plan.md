# v2 release plan

## Product contract

Keep the existing Windows stack and a separate Chromium extension. The normal workflow is creating or joining a session, seeing the host's actual connection state, and using only controls the host explicitly permits. Server configuration belongs in advanced settings. No required account for the initial design.

Optional integrations are hidden when disabled, not merely disabled visually. The host must be able to pause or revoke remote control immediately. Spotify and audio have independent session-scoped settings. OBS effects must be opt-in, accessible and safe. Do not expose third-party personal data without a valid authorization and consent basis; privacy-sensitive legacy functionality is not a public release requirement.

## Delivery order

1. Foundation: single repository with the server source, reproducible checkout, remove tracked installers, baseline checks.
2. Server: versioned protocol, session ownership, expiring invitations, role and capability authorization, per-session state, abuse controls, negative integration tests.
3. Client and extension protocol migration: pairing, reconnect, revocation, actual state, compatibility errors.
4. Desktop UX: first-run onboarding, session view, compact mode, optional modules, settings, accessibility.
5. Extension UX: guided host setup, visible connection state and permission controls.
6. Integrations: isolated Spotify authorization, audio routing, consent-aware messaging and safe optional OBS effects; English and French.
7. Distribution: (A) separate private v2 packages and Windows installer/smoke pipeline; (B) authenticated update metadata and client verification; (C) manual prerelease promotion of the exact approved installer, separate stable/preview feeds, and forward rollback. See [release procedure](../Installer/updates.md). No stable or public release before all gates pass.
8. Public repository: (A) publication audit and build isolation; (B) bilingual documentation, contribution templates and vulnerability reporting; (C) [repository governance](governance.md); (D) website and external beta. See [publication blockers](publication-audit.md).

## Release gates

- No global shared client password, cross-session data or unauthorized role escalation.
- No public distribution of unauthorized platform integrations; obtain required permissions and review privacy obligations before release.
- Verify current and previous client compatibility or provide an explicit migration and rollback path.
- Scan full Git history and release artifacts for secrets and personal data; rotate any exposed credentials. Removing files from HEAD does not remove them from history.
- Real Windows build and installer tests, extension browser tests, server integration and negative authorization tests.
- No automatic production deployments or stable releases from these development branches.
- Public documentation must describe implemented behavior, not planned features.

Each phase is a separate reviewable change. Keep production on its existing deployment until the replacement has passed validation.
