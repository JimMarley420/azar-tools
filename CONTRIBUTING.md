# Contributing

The repository is private during v2 development. Contributions are limited to authorized collaborators.

## Changes

Start from current `main` and use a dedicated branch. Keep each pull request focused on one behavior or bug. Describe the affected components, the expected behavior and the actual verification. Use the [development guide](docs/development.md) for test commands. Include a regression test when changing protocol, authorization or update verification behavior. Do not weaken tests to pass CI.

The three application checks and both metadata checks must pass on the proposed commit. Use the [repository governance policy](docs/governance.md) for Conventional Commit titles, update labels and reruns after metadata edits. Changes to installer behavior also require the optional native Windows job before distribution. The maintainer reviews and merges; a green pipeline does not authorize a release or deployment.

## Boundaries

Do not introduce collection of third-party personal data, automatic guest actions outside explicit grants, credential logging or integrations that bypass platform restrictions. Do not restore historical Windows code or include archived browser or relay scripts in distribution packages. Never commit installers, local environment files, signing keys or test logs containing private data.

Use English for code, commits and PRs. User-facing changes must preserve French and English translations. Keep documentation consistent with shipped behavior. Do not add dependencies without a specific need and review of licensing and security.

For a vulnerability, follow [SECURITY.md](SECURITY.md), not the public issue form. Publication remains subject to [the audit checklist](docs/publication-audit.md).
