# Publication audit

Status: **blocked — private repository only.**

## Confirmed findings

| Finding | Evidence | Required action |
| --- | --- | --- |
| Historical binary artifacts | Commit `66c0ad1198839f7c56f4e6d3458772b364887c1c` contains five legacy setup executables under `dist/` (approximately 48–49 MB each). They are absent from current HEAD, not from history. | Inspect historical binaries and metadata locally. Prefer a new reviewed source-only public repository if history cannot be safely published. Do not change visibility or rewrite history automatically. |
| Legacy source in current HEAD and history | `server/server.js`, `server/geo-overlay.html` and manual diagnostics remain in the private source tree. Retired Windows and extension implementations remain in history. The supported start command and Docker image use the v2 relay only. | Keep private; exclude retired server functionality from public source and artifacts pending privacy and consent review. Verify all refs before publication. |
| First-party ownership and license | The maintainer confirmed ownership of original project code (including the imported relay) and original logo on 2026-11-28. New versions use AGPL-3.0-only for code and separate branding rights. | Retain earlier license grants; review third-party redistribution conditions and verify corresponding source availability for new distributions. |
| Incomplete history verification | Connector inspection covers selected trees and current source, not all refs, unreachable objects, binary contents or old server history. | Complete full local scan and rotate any exposed credentials before publication. |

## Dependency inventory

| Component | Dependency | Declared license |
| --- | --- | --- |
| Relay | ws 8.21.3 (lockfile) | MIT |
| Retained historical server | dotenv 16.6.1 (lockfile) | BSD-2-Clause |
| Windows | [WPF-UI 3.0.5](https://www.nuget.org/packages/WPF-UI/3.0.5) | MIT |

The browser ZIP includes the project license. The Windows package includes the project license and six upstream WPF-UI license texts copied from [WPF-UI 3.0.5 at commit 9f73807](https://github.com/lepoco/wpfui/tree/9f73807d15c02024c55a0cc05f9d96ccc860f660). The Segoe notice does not grant font redistribution rights; the upstream source tree contains Fluent System Icons fonts, and the actual package must still be reviewed for any restricted font payload. The installer smoke test compares the installed notices against source. License identifiers and included notices alone do not establish complete distribution compliance. Review the resolved NuGet graph, the actual self-contained Windows installer, container base image, third-party assets and their license texts before publication. npm and NuGet audit checks are part of CircleCI; passing them does not establish the absence of all vulnerabilities or satisfy licensing obligations.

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
- [x] Maintainer confirmation of original code and logo ownership.
- [ ] Third-party dependency, resource and distribution license compliance verified.
- [ ] Corresponding source for each AGPL binary release and deployed relay revision available to recipients/users as applicable; no private history or secrets exposed. The relay image prepares an allowlisted archive of its own source and build inputs; download is disabled until explicitly authorized. Verify the exact served archive, public source offer, and client release source before public distribution.
- [ ] Public source reviewed to exclude unauthorized legacy functionality and private configuration.
- [ ] V2 real Windows install/upgrade/uninstall, Chromium browser, relay and end-to-end signed-update tests passed on the exact candidate.
- [ ] Platform authorization and privacy obligations reviewed.
- [ ] Maintainer explicitly approves public source and distribution.

A source-only public repository is a proposed safer option, not a created or published repository. Keep the original repository and production service private. No public release is authorized by passing CI.
