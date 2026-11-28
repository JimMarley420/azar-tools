# Security policy

## Reporting a vulnerability

Do not file an ordinary issue or pull request containing an exploit, credentials or personal data. Contact the repository maintainer privately using an existing authorized communication channel. If GitHub private vulnerability reporting is enabled, use the repository's Security tab instead. If it is unavailable and you have no private channel, do not disclose sensitive details in public; ask the maintainer for a secure contact method.

Include the affected commit/version, component, impact, minimal reproduction using your own test accounts and a redacted description of relevant logs. Do not test against other people's sessions or the production service without explicit permission. Do not send signing keys, live invitations, resume credentials or third-party personal data.

The maintainer will investigate on a private branch and coordinate remediation before disclosure. No response-time or public support commitment is established during private development.

## Scope

The v2 relay, Chromium package, Windows distribution and signed update verification are in scope for private development testing. Historical browser and relay code is outside the supported distribution; the historical Windows implementation has been removed from the working tree. No public release or security-supported version has been declared. See [publication blockers](docs/publication-audit.md).
