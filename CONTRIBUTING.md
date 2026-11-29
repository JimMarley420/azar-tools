# Contributing

Branch from `main` and open a focused pull request. Use English for code, commits and PRs. Keep English and French interfaces and user documentation in sync.

## Pull requests

- Use a Conventional Commit title and include regression coverage for changes to protocol, authorization or update verification.
- Windows distribution changes need one maintainer-assigned label from `update: optional`, `update: recommended` and `update: required`. Omit the update-policy label on documentation-only PRs. `release: prerelease` routes eligible Windows changes through prerelease testing.
- Wait for `validate-pr-title`, `validate-update-label` and `validate-applications` before merging. Keep generated installers, credentials and personal logs out of Git.

See [CI and releases](https://github.com/JimMarley420/azar-tools/wiki/CI-and-releases) for versioning and release inputs.

## Build from source

The [development guide](https://github.com/JimMarley420/azar-tools/wiki/Development) covers local extension and relay setup, WPF compilation, all three installer targets, and test commands. The repository’s [update contract](Installer/updates.md) describes what the installer and signed update pipeline must preserve.

## License

Contributions are licensed under AGPL-3.0-only. You retain copyright in your contributions. Disclose third-party code and resources and retain their notices. See [PROJECT-NOTICE.txt](PROJECT-NOTICE.txt) for branding rights.

Report security issues according to [SECURITY.md](SECURITY.md).
