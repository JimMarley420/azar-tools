# Repository governance

## Pull requests

Use a Conventional Commit title: `feat(windows): add compact controls`, `fix(chromium): restore host state`, `docs: update setup guide`. The title check and Windows update-label check run independently of the three existing validation jobs.

A PR touching Windows application source or installer payload/build inputs requires exactly one of `update: optional`, `update: recommended`, `update: required`, selected by the maintainer. Mixed changes follow the Windows rule. Server-only, Chromium-only, docs-only and test-only changes must not carry an update label. Renames check both paths. Legacy Windows source within the project is conservatively included. The policy is classification for review, not a release trigger or minimum-supported-version enforcement.

PR metadata checks query GitHub for the exact checked-out commit and one open PR to main. Create a fine-grained PAT scoped only to this repository with Pull requests: Read-only and Metadata: Read-only. Set it as `PR_METADATA_TOKEN` in CircleCI Project Settings > Environment Variables; do not commit it. Do not expose private tokens to fork builds or untrusted collaborators. Before public contribution is enabled, replace this private-development setup with a trusted metadata-check execution boundary. Missing credentials or ambiguous/missing PRs fail closed.

After editing a title or label, rerun the affected checks (or rerun the workflow). GitHub commit statuses do not automatically invalidate on metadata edits: the maintainer must verify the current title and labels immediately before merge. The release procedure remains manual; no labels or check results publish an installer.

## Validation scope

The six check contexts run independently. Application jobs stop before dependency installation and compilation when their inputs are unaffected. Chromium and Windows changes also run the relay tests; server, CI configuration, scope logic and unknown paths run all application jobs. Website inputs run `validate-website` without application builds unless the PR also touches application inputs. The shared product icon also triggers Chromium and relay validation. Website-linked guides are checked for link validity. Other documentation and labeler-only changes run metadata and governance tests without application builds. The release-promotion tests and governance tests always run in validate-extension.

Main, installer builds and pipelines triggered with `full-validation: true` run the full suite. Missing or inconsistent PR metadata also selects full validation. A not-applicable job logs its decision and produces no application artifact. Scope is determined from the exact open PR and both rename paths.

## Labels

The canonical catalog is [labels.json](../.github/labels.json). With GitHub CLI authenticated as the maintainer, in PowerShell from a checkout of this branch:

```powershell
$labels = Get-Content .github/labels.json -Raw | ConvertFrom-Json
foreach ($label in $labels) {
    gh label create $label.name --repo JimMarley420/azar-tools --color $label.color --description $label.description --force
    if ($LASTEXITCODE -ne 0) { throw "Label setup failed: $($label.name)" }
}
```

This creates or updates the named labels without deleting others. Type and area labels are additive. Priority and update labels are manual; remove obsolete area/type labels manually when a change is re-scoped.

## Cloudflare Worker

The dedicated [Worker](../tools/auto-labeler/worker.mjs) accepts signed GitHub webhooks at `/github`. It handles issues opened/reopened/edited, PRs opened/reopened/synchronized/edited, and the maintainer's `/label-this` comment. It checks the repository identity and HMAC, uses both current and previous file paths, adds only existing type/area labels and never posts comments.

Use a separate fine-grained PAT for the Worker, restricted to this repository, with Issues: Read and write, Pull requests: Read-only, Metadata: Read-only. Generate a separate high-entropy webhook secret. Keep both out of Git and CI. With Wrangler already installed and authenticated, from `tools/auto-labeler`:

```sh
wrangler deploy
wrangler secret put GITHUB_TOKEN
wrangler secret put WEBHOOK_SECRET
```

Add a GitHub repository webhook using the actual deployed HTTPS Worker URL plus `/github`, content type application/json, the same webhook secret, SSL verification enabled, and individual events Issues, Pull requests and Issue comments. Check a ping and a test issue/PR delivery. Do not reuse the PresetLauncher token or webhook secret. Deploy only after maintainer authorization; the Worker does not require changes to the relay.

## Ruleset

Once all five check contexts have appeared and succeeded on a PR, retain the existing required checks and add:

- `ci/circleci: validate-pr-title`
- `ci/circleci: validate-update-label`

Keep the three application checks required. Protect main from direct pushes and require PRs as before. The installer workflow stays optional for ordinary PRs and mandatory for release candidates. Do not weaken protections to bypass missing setup. If the private repository plan does not support rulesets, keep visibility private and enforce the same checks manually until protections are available.
