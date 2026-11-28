# Repository governance

## Pull requests

Use a Conventional Commit title: `feat(windows): add compact controls`, `fix(chromium): restore host state`, `docs: update setup guide`. The title check and Windows update-label check run independently of application validation jobs.

A PR touching Windows application source or installer payload/build inputs requires exactly one of `update: optional`, `update: recommended`, `update: required`, selected by the maintainer. Mixed changes follow the Windows rule. Server-only, Chromium-only, docs-only and test-only changes must not carry an update label. Renames check both paths. Legacy Windows source within the project is conservatively included. The policy is classification for review, not a release trigger or minimum-supported-version enforcement.

PR metadata checks query GitHub for the exact checked-out commit and one open PR to main. During private development, use a fine-grained PAT scoped only to this repository with Pull requests: Read-only, Contents: Read-only and Metadata: Read-only, configured as `PR_METADATA_TOKEN` in CircleCI. Never commit it.

Public PR metadata and release listing reads support anonymous requests when no token is present. Private resources, API errors, ambiguous PRs and incomplete metadata still fail closed for metadata checks. Anonymous GitHub REST requests have a shared rate limit; a rate-limit failure is not a passing check.

Before enabling public contributions, verify the CircleCI integration supports the intended fork PR trigger and checks. Do not pass project secrets or privileged contexts to untrusted builds; keep fork secret sharing disabled. Move credentials needed by main setup, release ledger and other privileged jobs to a trusted execution boundary before removing the private project-level token. The release ledger asset reader still requires its read-only credential. Review the actual source of the CI configuration and commit statuses: a secretless PR build is not itself trusted merge-time policy enforcement. Test a real external PR with no secrets before opening contribution workflows.

After editing a title, rerun the title check. Once the Worker policy rerun is configured, adding or removing an update label queues only the existing update-label job for the exact current PR commit. GitHub commit statuses do not automatically invalidate on metadata edits: the maintainer must verify the current title and labels and the fresh job result immediately before merge. The release procedure remains opt-in; no labels or check results alone publish an installer. Add or remove `release: prerelease` before merge to select the test channel, independently of the update policy. It does not invalidate or rerun PR checks. The label is ignored on PRs without Windows release inputs, including when grouped with other PRs. The release planner reads the eligible merged PR's GitHub label-event history; same-second ambiguity selects prerelease and inconsistent history blocks publication. Later label edits do not change the route. Do not rename or delete release routing labels while they are in use.

## Validation scope

The setup workflow runs one small `select-validation` job. It determines the scope from the exact open PR and both rename paths, then continues the same pipeline using `.circleci/continue.yml`. Excluded application jobs are filtered before any executor is allocated. Chromium and Windows changes also run relay tests; server changes run all three application jobs; CI configuration, scope logic and unknown paths run all four. Website inputs include the shared product icon and linked guides.

The `validation` continuation workflow always schedules `validate-pr-title`, `validate-update-label` and `validate-applications`. The latter depends on the title check and every applicable application job; it runs the existing governance, release and Worker regression suites. The title check anchors this aggregate when all four application jobs are filtered out. The update-label job remains independent, with no downstream dependencies on PRs, so its targeted rerun does not repeat setup or builds.

Main, installer builds, release candidates and pipelines triggered with `full-validation: true` run all four application validations. Missing or inconsistent PR metadata selects full validation. The original trigger parameters remain unchanged; the continuation uses distinct internal parameters to avoid conflicts on API-triggered pipelines. Continuation failures block the pipeline; trigger a fresh pipeline rather than rerunning the setup workflow.

## Labels

The canonical catalog is [labels.json](../.github/labels.json). With GitHub CLI authenticated as the maintainer, in PowerShell from a checkout of this branch:

```powershell
$labels = Get-Content .github/labels.json -Raw | ConvertFrom-Json
foreach ($label in $labels) {
    gh label create $label.name --repo JimMarley420/azar-tools --color $label.color --description $label.description --force
    if ($LASTEXITCODE -ne 0) { throw "Label setup failed: $($label.name)" }
}
```

This creates or updates the named labels without deleting others. Type and area labels are additive. Priority, update and release labels are manual; remove obsolete area/type labels manually when a change is re-scoped.

## Cloudflare Worker

The dedicated [Worker](../tools/auto-labeler/worker.mjs) accepts signed GitHub webhooks at `/github`. It handles issues opened/reopened/edited, PRs opened/reopened/synchronized/edited, and the maintainer's `/label-this` comment. It checks the repository identity and HMAC, uses both current and previous file paths, adds only existing type/area labels and never posts comments.

Use a separate fine-grained PAT for the Worker, restricted to this repository, with Issues: Read and write, Pull requests: Read-only, Metadata: Read-only and Commit statuses: Read-only (for locating the policy job). Generate a separate high-entropy webhook secret. Keep both out of Git and CI. With Wrangler already installed and authenticated, from `tools/auto-labeler`:

```sh
wrangler deploy
wrangler secret put GITHUB_TOKEN
wrangler secret put WEBHOOK_SECRET
wrangler secret put CIRCLECI_TOKEN
```

Add a GitHub repository webhook using the actual deployed HTTPS Worker URL plus `/github`, content type application/json, the same webhook secret, SSL verification enabled, and individual events Issues, Pull requests and Issue comments. Check a ping and a test issue/PR delivery. Do not reuse the PresetLauncher token or webhook secret. Deploy only after maintainer authorization; the Worker does not require changes to the relay.

### Targeted update-label reruns

Use a dedicated CircleCI personal API token as `CIRCLECI_TOKEN` in the Worker only. CircleCI v2 workflow rerun requires a personal token; restrict the token's account access wherever possible and revoke it if exposed. Never place the token in PR pipelines, repository variables or webhook payloads. Deploy the updated Worker with its SQLite Durable Object migration; no additional webhook event subscription is needed.

The signed PR labeled/unlabeled events for the `update:` namespace enqueue a rerun per exact same-repository PR head. Other labels do not trigger CircleCI. The queue coalesces nearby deliveries, waits for a terminal workflow, independently verifies the exact CircleCI project, pipeline repository, branch and revision (OAuth vcs or GitHub App PR trigger and Git checkout metadata when vcs is absent), and the standalone job's identity/dependencies, and posts only its UUID to CircleCI with SSH disabled. A later edit waits for the earlier rerun and its updated GitHub status. Missing or conflicting checkout metadata stops the rerun; the GitHub App path accepts PR-triggered pipelines only. Missing workflow status or an active workflow is polled for up to one hour; temporary CircleCI read failures are retried with jitter; rate-limit responses and ambiguous submissions are logged for manual reconciliation, not retried blindly. An ambiguous submission disables automatic retries on that PR head; use a targeted manual rerun or a new commit. No commit status is written by the Worker.

Use a disposable PR to verify additions, removals, two labels, unrelated labels, and label changes during an active workflow. Confirm that only validate-update-label gets a new job and that the other check results remain unchanged. Inspect Worker logs if the rerun is not queued or completed. A failed delivery or API failure requires a targeted manual rerun. The existing commit-status race remains: this is an automation convenience, not atomic metadata enforcement, and it does not protect against malicious branch code or a privileged status writer. Keep manual merge verification until a trusted merge-time enforcement boundary is available.

## Ruleset

The required check contexts for the dynamic pipeline are:

- `ci/circleci: validate-pr-title`
- `ci/circleci: validate-update-label`
- `ci/circleci: validate-applications`

The aggregate requires every applicable application check and the governance suite. Only after observing the aggregate on a successful full validation and a documentation-only PR, replace the four individual application requirements with the aggregate in the main ruleset. Do not require filtered checks or use the setup workflow alone as a merge gate. Keep both metadata checks, require PRs, and protect main from direct pushes. The installer workflow remains optional for ordinary PRs and mandatory for release candidates. If private repository rulesets are unavailable, enforce these three checks manually without changing repository visibility.
