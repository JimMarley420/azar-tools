# Release trust and promotion

## Build configuration

Distribution builds have no update authority by default. Use a dedicated RSA 3072 or 4096-bit key. Keep an offline backup. Automated signing uses only the restricted `azarremote-release` context's `UPDATE_SIGNING_KEY_B64` (base64 PKCS#8 PEM); never store it in repository or project-level variables. The signing job creates a temporary owner-only key file and removes it after use. The separate offline signing commands remain supported. Embed only the base64 DER SubjectPublicKeyInfo public key (`V2UpdatePublicKey`) via build environment variables. The application reads releases from the fixed JimMarley420/azar-tools repository without credentials. A new trusted client build is required to change the pinned key or repository.

The default local installer version in `Installer/v2-version.txt` is a numeric version starting at 2.0.0 (Windows components at most 65534). The release *channel*, not the executable filename or version, distinguishes a test release from a promoted stable release. Existing 2.0.0-preview.1 development builds must be replaced manually with a trusted v2 build; the old updater cannot parse the new numeric version.

## Version planning

The read-only planner `.circleci/release_plan.py` reuses the Windows path and update-label policy, classifies exact first-parent main merges, and calculates a proposed numeric version and minimum supported version. Windows changes always require a release bump: breaking changes are major, features minor, and other Windows artifact changes patch. Non-Windows changes do not trigger Windows releases. The strongest update label across included changes determines the proposed policy; required raises the minimum to the target version, otherwise the previous minimum is preserved. The independent `release: prerelease` label selects the prerelease route if present at merge on any included PR that changes Windows release inputs. Labels on non-release PRs are ignored even when grouped with a Windows release, including the initial release. Without it, the route is stable after the first approved release and when no newer prerelease is pending. The first publication is always a prerelease, regardless of labels. Non-Windows changes alone still do not require a new Windows release. Label history is checked against the exact merge commit; later edits do not alter the route. A label change in the same second as the merge selects prerelease conservatively.

Before the first release, the explicit first-release mode proposes 2.0.0 using the fixed rollout commit. Subsequent planning needs the last verified stable release commit, version, minimum, and the newest allocated version if a newer prerelease exists. The caller must verify the release ledger and fetch upstream main; the planner does not verify signatures or reserve versions by itself. Its output is a proposal, not signed metadata or permission to publish. The candidate pipeline passes the calculated numeric version directly to the Windows build and smoke test without changing tracked source. Subsequent plans use the newest stable release's signed stable.json asset (including source SHA, installer digest and minimum version) and all reserved numeric tags. Tags must be lightweight and match the signed source. An existing newer prerelease forces subsequent candidates to remain prereleases until promotion. No new Windows changes since the latest allocation means no new candidate. The bump rank uses only changes since that allocation; policy and routing still account for all changes since stable. Unaccounted tags or drafts require manual reconciliation.

## Browser extension releases

The automatic main pipeline runs `publish-extension` after validation when `AZAR_RELEASES_ENABLED=true`. It uses the restricted release context and the same publication serial group as Windows. The browser ZIP and SHA-256 file use tags `extension-v<version>` and assets `AzarRemote-Extension-<version>.zip` and `AzarRemote-Extension-<version>.zip.sha256`. The extension version comes from its manifest. Increase that version when distributed files change; the publisher rejects different bytes under an existing version. Repeated publication of identical bytes is a no-op. Extension releases never become the Windows latest release and never allocate a Windows version.

## Candidate approval

1. Trigger a main pipeline with `release-candidate: true` to run all application and governance validations, plan the release, build the native installer, and verify the workspace artifacts. Leave `publish-prerelease: false` for a build-only run. The optional `build-installer: true` workflow remains available for standalone smoke tests.
2. Download the exact setup, checksum and candidate.json from the successful native Windows job. Verify commit, workflow, job, version and SHA-256 against the CircleCI job; the receipt is not a signed CI attestation. Keep an immutable copy outside the temporary CI artifact retention window.
3. With the same source checkout and offline signing key, generate a signed schema-2 preview manifest from the matching release plan. A build with no matching public-key fingerprint cannot be signed by this tool.

```sh
node tools/sign-preview.cjs preview /artifacts/AzarRemote-2.0.0-Setup.exe /offline/private-key.pem /artifacts/candidate.json /artifacts/release-plan.json /artifacts/preview.json
```

4. Configure the restricted `azarremote-release` context: `RELEASE_PUBLISH_TOKEN` (fine-grained Contents: Read and write for this repository only) and `UPDATE_SIGNING_KEY_B64`. Restrict it to this project and `pipeline.git.branch == "main" and not job.ssh.enabled`. Set the public key in project variables. No update URL is required. The read-only metadata token needs Contents: Read and Pull requests: Read. Set `AZAR_RELEASES_ENABLED=true` only after completing trust configuration and repository protections. A manual publication or promotion still requires the restricted context. The signing job rejects a private key that does not match the configured public key before signing any metadata. Main pipelines then plan automatically, skip release builds when no new Windows inputs exist, and publish a signed stable release or prerelease according to the merged labels. Manual `release-candidate: true` plus `publish-release: true` uses the same routing; the older `publish-prerelease: true` remains prerelease-only. Both publication paths are restricted to a private repository. The job verifies the exact assets in a draft before publishing. Build receipts and release plans remain in CircleCI artifacts; GitHub receives the installer, checksum and signed channel manifests. Release notes use the merged Windows PR titles included in the release plan, with a v2 overview for the initial release. Draft releases carry an authenticated CI receipt binding the source, release notes and expected asset digests. A subsequent serialized publication job can remove an unchanged, untagged interrupted CI draft, including a partial upload. Unknown, edited, tagged or inconsistent drafts require manual reconciliation. The receipt is removed when the release is published. The signed manifests and installer are GitHub release assets. Private GitHub downloads remain manual. For prereleases, collect tester approval of the exact installer digest.

## Private acceptance tests

Record the source commit, candidate version, installer SHA-256, Chromium package source commit, and the Windows and browser versions with the results. Use the exact candidate for tester approval. Use isolated test signing keys for automated transport and signature tests. Live unauthenticated update checks require a public repository.

| Area | Expected result |
| --- | --- |
| Windows clean install | On a disposable Windows account, run the native installer workflow and open the installed app. Check direct access to the session form, all pages at normal and minimum window sizes, French and English, both themes, high contrast, keyboard navigation and compact mode. Verify that the theme preference survives restart. Uninstall and verify the app files and registration are gone. |
| Windows version upgrade | Verify the previous trusted setup digest. During the native candidate build, retain its matching `publish/AzarRemote.exe` for the smoke script's binary comparison, then run the smoke command below using the previous setup. If only the CI installer artifact is available, run both installers manually and verify the installed version against the candidate receipt. On a separate manual run, change the language and UI preferences before upgrading and verify them after the candidate opens. If this is the first numeric v2 candidate, record the absence of a previous numeric version and exercise the manual migration for any older suffixed previews in use. |
| Chromium and relay | Load the packaged extension and configure the local relay for its extension ID. Create and redeem a single-use invitation, grant and revoke permissions, pause host control, interrupt the connection briefly and confirm reconnection. Check that a second session cannot see or control the first. Use an authorized test tab for any site interaction. |
| Optional integrations | Exercise the enabled features individually with authorized test accounts and input. Confirm the corresponding guest controls disappear when disabled. Check messaging and speech, Spotify approval, local audio restoration, and OBS marker visibility. |
| Signed updates | Start from an older numeric v2 test build with the same test trust configuration. Check the stable channel by default and preview only when selected. Confirm the warning before enabling test releases and verify that cancelling leaves the stable selection active. Confirm the setup download and SHA-256 verification. With disposable copies, confirm rejection of expired or altered metadata, an altered installer, and an equal or older version. Confirm the client opens the normal setup wizard only after verification and explicit consent, then closes. Confirm the releases page opens in the default browser if anonymous access is denied. |
| Landing page | Serve the static site locally and check both languages, navigation, keyboard focus, and narrow and wide viewports. |

On a disposable Windows account, from a checkout at the candidate commit:

```powershell
.\Installer\smoke-v2.ps1 -OutputDir .\dist\windows-v2 -PreviousSetup C:\QA\AzarRemote-2.0.0-Setup.exe
```

Set the previous installer path to a trusted setup with a strictly lower numeric v2 version. Omit the parameter for the clean-install smoke test. Keep candidate acceptance results private and link them to the installer digest before promotion.

## Stable promotion

Verify all release gates, including privacy, license and platform authorization, before promotion. Keep the latest signed stable manifest in an offline release ledger. Use `--first-release` only if no stable release has ever existed. Attach the resulting stable.json asset to the matching GitHub release before making it stable. Never remove release tags to free a version.

```sh
node tools/sign-preview.cjs promote /artifacts/AzarRemote-2.0.0-Setup.exe /offline/private-key.pem /artifacts/preview.json APPROVED_SHA256 --first-release /artifacts/stable.json
```

Replace APPROVED_SHA256 with the digest approved by testers. For subsequent releases replace --first-release with the path to the previous signed stable manifest. The tool verifies the preview signature and expiry, approval digest, exact installer bytes, increasing stable version, nondecreasing minimum supported version and fresh output path. Required policy raises the minimum to the release version; other policies preserve the previous stable minimum. Renewal preserves the policy and minimum exactly. It does not independently verify tester identity or CI status; the maintainer must do so. It cannot publish releases or upload files.

For automated GitHub promotion, trigger a main pipeline with Boolean parameter `promote-prerelease: true`. The setup job verifies the newest prerelease signature and freezes its version and installer digest in the continuation parameters. Confirm the version shown in `approve-promotion-v<version>` matches the tested release, then approve it in CircleCI. If a newer release appears before approval, promotion fails instead of switching targets. Only the newest allocated prerelease may be promoted. The job verifies its signed preview ledger, downloads and hashes the existing installer, signs stable metadata against the previous stable floor, uploads stable.json and verifies all asset digests before marking it stable. The approved ledger may be expired as a feed manifest; its signature and exact approved bytes must still verify. No installer is rebuilt. Normal clients select the highest numeric stable GitHub release; opted-in preview clients select the newest numeric release only when it is a prerelease. Both retrieve the corresponding signed manifest and exact versioned installer, following at most one HTTPS redirect to an allowed GitHub release asset host. Neither uses credentials. The client never executes a downloaded installer.

Manifests expire after three days. Renew the last approved stable version with the exact same bytes and previous signed manifest:

```sh
node tools/sign-preview.cjs renew /artifacts/AzarRemote-2.0.0-Setup.exe /offline/private-key.pem /ledger/stable.json /artifacts/stable-renewed.json
```

Keep the signed manifests and artifacts. Manifest renewal on GitHub is not yet automated; do not allow an expired release manifest to remain the active update source.

## Incident / rollback

- Stop serving a faulty manifest, withdraw the GitHub release from discovery, and retain evidence. Clients with cached or still-valid signed manifests may still install; withdrawal is not revocation.
- Preserve the known-good source, artifact, checksum and settings schema. Revert the faulty changes on a new branch, bump the version above every affected release (for example 2.0.1 after 2.0.0), rebuild once, validate and promote through the same process. Never reuse a published version for different bytes.
- Clients reject downloads of equal and older installed versions. Verified schema-2 policy, minimum version, latest observed release and artifact identity persist separately per channel in Windows DPAPI CurrentUser state. A lower observed release or different policy/artifact at the same version is rejected; the stable minimum cannot decrease, while a newer preview can have a lower proposed minimum; deletion of the policy file with its initialization marker intact fails closed. Preview does not change stable state. Schema-1 manifests are rejected. This is local anti-rollback, not a defense against deleting/restoring all state or code tampering by the same Windows user. Session enforcement and update prompts are separate from this verification layer. A previously installed higher preview is not downgraded when switching to stable. Provide a separate manually verified recovery installer if an application cannot start; test settings compatibility before offering recovery.
- For key compromise, suspend distribution and ship a new independently trusted client with a new pinned key. No remote key rotation or revocation protocol is implemented. A valid signature authenticates bytes, not publisher Authenticode or safety. Expiry and the persisted high-water mark limit replay, but cannot prevent withholding newer manifests from a client that has never observed them.

No feed, release or production deployment is provisioned by the code change itself.
