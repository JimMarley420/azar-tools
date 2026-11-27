# Release trust and promotion

## Build configuration

Distribution builds have no update authority by default. Keep a dedicated RSA 3072 or 4096-bit private key offline, outside the repository and CI. Back it up securely. Embed only the base64 DER SubjectPublicKeyInfo public key (`V2UpdatePublicKey`) and a fixed HTTPS directory ending in / (`V2UpdateBaseUrl`) via build environment variables. A new trusted client build is required to change either; never fetch a replacement key from the feed.

The installer version in `Installer/v2-version.txt` is a numeric v2 version (for example 2.0.0). The release *channel*, not the executable filename or version, distinguishes a test release from a promoted stable release. Existing 2.0.0-preview.1 development builds must be replaced manually with a trusted v2 build; the old updater cannot parse the new numeric version.

## Candidate approval

1. Commit the next unused version on the intended source branch. Merge only after the three required checks pass. Trigger CircleCI on that exact commit with `build-installer: true`, configured public key and endpoint. Confirm validate-installer and the three normal checks passed on that commit.
2. Download the exact setup, checksum and candidate.json from the successful native Windows job. Verify commit, workflow, job, version and SHA-256 against the CircleCI job; the receipt is not a signed CI attestation. Keep an immutable copy outside the temporary CI artifact retention window.
3. With the same source checkout and offline signing key, generate a signed preview manifest. A build with no matching public-key fingerprint cannot be signed by this tool.

```sh
node tools/sign-preview.cjs preview /artifacts/AzarRemote-2.0.0-Setup.exe /offline/private-key.pem /artifacts/candidate.json /artifacts/preview.json
```

4. Create a private GitHub prerelease manually with the exact tested installer and SHA-256, only for authorized testers. Keep the repository private. Collect tester approval of the exact digest after install/upgrade/uninstall, real Chromium and relay validation. The preview selection in the client is opt-in per launch, **not** access control. Do not publish a preview feed or artifact to an unauthenticated endpoint if it must remain private; private GitHub downloads are manual until authenticated feed access is provided.

## Stable promotion

Verify all release gates, including privacy, license and platform authorization, before promotion. Keep the latest signed stable manifest in an offline release ledger. Use `--first-release` only if no stable release has ever existed.

```sh
node tools/sign-preview.cjs promote /artifacts/AzarRemote-2.0.0-Setup.exe /offline/private-key.pem /artifacts/preview.json APPROVED_SHA256 --first-release /artifacts/stable.json
```

Replace APPROVED_SHA256 with the digest approved by testers. For subsequent releases replace --first-release with the path to the previous signed stable manifest. The tool verifies the preview signature and expiry, approval digest, exact installer bytes, increasing stable version and fresh output path. It does not independently verify tester identity or CI status; the maintainer must do so. It cannot publish releases or upload files.

When authorized, promote the existing GitHub prerelease without replacing the installer. Upload the immutable installer to the configured HTTPS directory first, verify its hash from that endpoint, then atomically replace the stable.json pointer. Do not recompile or rename artifacts. Normal clients check stable.json; only explicitly opted-in clients check preview.json. Both use the same trusted public key and exact installer filenames without redirects. The client never executes a downloaded installer.

Manifests expire after three days. Renew the last approved stable version with the exact same bytes and previous signed manifest:

```sh
node tools/sign-preview.cjs renew /artifacts/AzarRemote-2.0.0-Setup.exe /offline/private-key.pem /ledger/stable.json /artifacts/stable-renewed.json
```

Keep the signed manifests and artifacts; replace the feed pointer atomically only after validation. There is no unattended signing job.

## Incident / rollback

- Stop serving a faulty manifest, withdraw the GitHub release from discovery, and retain evidence. Clients with cached or still-valid signed manifests may still install; withdrawal is not revocation.
- Preserve the known-good source, artifact, checksum and settings schema. Revert the faulty changes on a new branch, bump the version above every affected release (for example 2.0.1 after 2.0.0), rebuild once, validate and promote through the same process. Never reuse a published version for different bytes.
- Clients reject equal and older versions, including when switching channels. A previously installed higher preview is not downgraded when switching to stable. Provide a separate manually verified recovery installer if an application cannot start; test settings compatibility before offering recovery.
- For key compromise, suspend distribution and ship a new independently trusted client with a new pinned key. No remote key rotation or revocation protocol is implemented. A valid signature authenticates bytes, not publisher Authenticode or safety. Expiry limits replay but cannot prevent withholding or replay of still-valid newer-than-installed manifests.

No feed, release, key or production deployment is provisioned by this repository change.
