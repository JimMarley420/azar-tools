# Azar Remote — Release roadmap

## Product contract

Keep the Windows application and separate browser extension. The normal workflow is creating or joining a session, seeing the host's actual connection state, and using only controls the host explicitly permits. Server configuration belongs in advanced settings. No required account or additional native updater for the browser extension.

Optional integrations are hidden when disabled. The host can pause or revoke control immediately. Spotify and audio have independent session-scoped settings. OBS effects must be opt-in, accessible and safe. Do not expose third-party personal data without a valid authorization and consent basis.

Use "browser extension" in user-facing copy, download labels and release assets. Reserve "Chromium" for relevant technical documentation. Claim compatibility with Chrome, Edge and Brave only after validating each browser.

## Current baseline

- Monorepo, multi-user relay, invitation and authorization protocol, reconnection, production WSS configuration and CircleCI relay deployment workflow are implemented.
- Windows workspace redesign (#44), retirement of legacy Windows application (#45), browser workspace redesign and retirement of legacy extension sources (#46), Windows update selection and test-release confirmation (#47) are merged.
- Windows release planning, signed candidate publication and same-artifact prerelease promotion are implemented. Live installer and deployment verification remain release gates.
- At the 2026-11-28 roadmap review, the latest published release was v2.2.0 with extension 1.14.1, while main contained extension 1.15.0. Release delivery must not depend on an unrelated Windows change.

## Remaining delivery order

Each workstream below is a separate reviewable change. Numbers are not reserved PR identifiers.

### 1. Browser extension release delivery

- Publish the extension when its distributed inputs change, independently of Windows installer builds. Documentation-only changes must not create releases.
- Use the existing allowlisted packager. Validate the fixed extension identity, manifest version, archive contents, size and SHA-256 before publication. Build from the validated main revision only, serialize publication, and never overwrite an already published version with different bytes.
- Adopt an explicit extension release namespace (proposed: extension-v1.16.0) and asset name AzarRemote-Extension-1.16.0.zip. First publish the current or next validated version, never the example version merely because it appears in this plan.
- Before introducing additional tags, update and regression-test the Windows tag/release ledger, allocation, promotion, and client discovery so extension releases cannot affect Windows version selection, signed policy, latest release, or approval. Preserve existing v2.x tags and historical Chromium-named ZIP assets. Extension-only releases must not replace the Windows latest-release pointer.
- Derive the ZIP version from the packaged manifest, enforce monotonic version changes for published content, and produce accurate release notes for extension changes. Stable is the default; any future preview route must remain separate.
- Publish only after the matching CI checks succeed. Verify uploaded asset identity and digest; reject duplicate or inconsistent assets. Re-running the same release must be safe.
- Keep publication private until the maintainer explicitly approves public distribution.

### 2. Extension update notification and ZIP download

- Add a shared update-discovery module for the toolbar popup and host page. Read the installed version from chrome.runtime.getManifest().version and compare numeric version components against the newest eligible stable extension release. Never use the Windows release version as the extension version.
- Use one bounded, cached metadata lookup, shared across both entry points; check when opened and periodically while the host page is open. Respect rate limits, retry with bounded jitter, and retain a last-known valid result only within its freshness policy. No constant background polling or native helper.
- Select only a stable, published release from the fixed repository and its expected versioned ZIP. Reject drafts, prereleases, malformed or duplicate metadata, missing packages, version mismatches, untrusted URLs and non-newer versions. Prefer verified release metadata and make checksum verification available to the user. Do not claim that downloading alone verifies the extracted bytes.
- Show a compact EN/FR update banner with installed/available version, a direct download link to the exact ZIP, release notes and a dismiss/postpone option scoped to that version. A newer release resets postponement. Use a toolbar badge when the same eligible update is known.
- Download only after an explicit click. Use an ordinary validated HTTPS download link where possible; do not add broad host permissions or downloads/nativeMessaging privileges without a demonstrated need. No automatic extraction, remote executable code, forced reload or session interruption.
- Provide short post-download instructions: extract into a fresh staging folder, end the session, replace files in the existing extension directory and reload from the browser's extensions page. Preserve manifest identity and profile preferences. Keep a backup of the previous trusted files for manual recovery.
- Handle offline, HTTP errors, private-repository access and API limits without blocking the main UI or falsely claiming the extension is current. Do not embed repository credentials. Real anonymous checks require public release access.
- Test equal/older/newer versions, numeric ordering, preview filtering, historical asset naming where applicable, missing and malformed assets, hostile URLs, offline/429 responses, cache expiry, postponement, explicit ZIP download, and unchanged session authorization. Verify the full unpacked upgrade in Chrome, Edge and Brave.

### 3. Windows update completion

- Preserve the stable-by-default selection and explicit warning before including test releases (#47).
- Add startup checks with a non-blocking flow, a localized update dialog with version and release notes, progress and cancellation, and the signed optional/recommended/required policy behavior. Do not interrupt an active session to install.
- Verify the normal Inno Setup handoff, close/reopen behavior, clean install, upgrade and uninstall on Windows using actual signed artifacts. Keep signature, hash, rollback and minimum-version protections.
- Automate signed manifest renewal before expiry with the restricted signing context, preserving installer bytes, version, policy and minimum. Test failed renewal and expired metadata without weakening verification.
- Verify stable and test-channel selection, promotion and forward rollback using real installs once release metadata is anonymously accessible. Do not embed GitHub credentials.
- Remove the private-only publication guard only as part of explicitly authorized public-release configuration, retaining exact-main, approval and signing protections.

### 4. Landing page and documentation

- Rework the bilingual landing site and README files to the level of finish of PresetLauncher. Keep the original Azar Remote brand and avoid developer-only notices in user-facing copy.
- Separate Windows and browser-extension download cards, versions and changelogs. Use real published assets, short installation/update instructions, feature descriptions and real EN/FR screenshots.
- Provide navigation, security/privacy information, documentation, support and contribution links; SEO metadata, canonical/hreflang, sitemap and responsive layout. Do not invent screenshots or validation claims.
- Remove stale public-facing private-development/local-relay descriptions and outdated legacy references. Keep internal audit blockers in technical records until resolved.

### 5. Website build and Pages automation

- Extend the existing CircleCI website job to validate and build the bilingual static site from verified release metadata; generate download links, version displays and changelogs without hardcoded versions or runtime secrets.
- Treat Windows and extension releases separately. Handle historical asset names; exclude internal receipts and metadata from user-facing download lists.
- Generate a deployable artifact, test links/assets and release filtering with fixtures, and prepare automatic deployment after stable publication. Reuse existing release-read credentials only inside restricted CI where needed.
- Prepare Pages without enabling it or making the repository public. Activate and verify the deploy job only after the maintainer approves the visibility change.

### 6. Security and release acceptance

- Review and remove remaining obsolete relay/server paths where safe; retain privacy/consent restrictions, existing session ownership and authorization checks. Do not restore invasive legacy behavior.
- Test relay abuse limits, concurrent sessions, revocation, reconnection, network interruption, origin checks, and end-to-end CircleCI-to-Coolify deployment and rollback. Review production access and credentials.
- Audit dependencies, licenses and branding rights, full Git history, all refs, previous release binaries and artifacts, secrets and personal data. Rotate exposed credentials. Update the factual [publication audit](publication-audit.md).
- Exercise the exact release candidate on supported Windows and all three browsers, including accessibility, compact and light/dark UI, Spotify, local audio, and safe OBS features. Record results and fix blocking regressions.

### 7. Publication

- Obtain explicit maintainer approval before changing visibility or enabling GitHub Pages.
- Enable repository rulesets and required checks; validate public-release pipeline configuration, public downloads, website deployment, anonymous update access and real update flows.
- Publish the first approved public release. Retain stable/preview routing for future testing; direct stable publication remains the normal development route once validation gates pass.

## Release gates

- No global shared client password, cross-session data or unauthorized role escalation.
- No public distribution of unauthorized platform integrations; obtain required permissions and review privacy obligations.
- Verify current and previous client compatibility or provide an explicit migration and rollback path.
- Scan full Git history and release artifacts for secrets and personal data; rotate exposed credentials. Removing files from HEAD does not remove them from history.
- Real Windows installer/update tests, browser upgrade tests, server integration and negative authorization tests.
- No production deployment or stable release from development branches. Public documentation must describe implemented behavior, not planned features.

See [release procedure](../Installer/updates.md), [governance](governance.md) and [publication blockers](publication-audit.md).
