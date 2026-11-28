# Publication audit

Status: **blocked — private repository only.**

## Confirmed findings

| Finding | Evidence | Required action |
| --- | --- | --- |
| Historical binary artifacts | Commit `66c0ad1198839f7c56f4e6d3458772b364887c1c` contains five legacy setup executables under `dist/` (approximately 48–49 MB each). They are absent from current HEAD, not from history. | Inspect historical binaries and metadata locally. Prefer a new reviewed source-only public repository if history cannot be safely published. Do not change visibility or rewrite history automatically. |
| Legacy source in current HEAD | `extension/webrtc-ip.js`, `extension/content.js`, `server/server.js`, `server/geo-overlay.html` and manual diagnostics. | Keep private; exclude from public source export. Review consent, platform permission and personal-data handling before any distribution. The v2 extension package is allowlisted. Historical Windows code and its installer have been removed from the working tree but remain in Git history. |
| Server license | Original private `JimMarley420/azar-tools-server` reports no repository license. The root Apache-2.0 license does not by itself establish authority over imported server code. | Obtain rights-holder confirmation and explicit license scope, including dependencies and branding. |
| Incomplete history verification | Connector inspection covers selected trees and current source, not all refs, unreachable objects, binary contents or old server history. | Complete full local scan and rotate any exposed credentials before publication. |

## Local verification before visibility change

Run on a private workstation with authorized access to both repositories. Use fresh mirror clones of both repositories (including all advertised refs), inspect tags, old branches, Git LFS objects, binary archives, PR attachments and release assets separately. Never upload unredacted scan output to GitHub or CI.

```sh
git clone --mirror <private-repository-url> private-audit.git
git -C private-audit.git fsck --full
git -C private-audit.git log --all --full-history --name-only --format= -- dist/ '*.exe' '*.zip' '*.pem' '*.pfx' '.env' '*.log'
gitleaks git --redact=100 --log-opts="--all" private-audit.git
```

Repeat for the original server repository. Use a trusted installed Gitleaks release. A clean result is necessary but not sufficient: review binary payloads, personal data, credentials not recognized by detectors, GitHub Actions/CircleCI artifacts and external deployment secrets. Do not treat a path inventory as a secret scan.

## Release blockers

- [ ] Full history and binary/artifact review completed, any exposed credentials rotated.
- [ ] Rights and licensing for server, assets and dependencies confirmed.
- [ ] Public source reviewed to exclude unauthorized legacy functionality and private configuration.
- [ ] V2 real Windows install/upgrade/uninstall, Chromium browser, relay and end-to-end signed-update tests passed on the exact candidate.
- [ ] Platform authorization and privacy obligations reviewed.
- [ ] Maintainer explicitly approves public source and distribution.

A source-only public repository is a proposed safer option, not a created or published repository. Keep the original repository and production service private. No public release is authorized by passing CI.
