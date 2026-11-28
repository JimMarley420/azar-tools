# Development and packaging

Azar Remote uses C# with .NET 10 and WPF for Windows, a Manifest V3 Chromium extension and a Node.js WebSocket relay.

## Local setup

Requirements: Windows, .NET 10 SDK, Node.js 22 and a Chromium browser.

From the repository root:

```powershell
npm ci --prefix server
node tools/package-extension.cjs
```

Load `dist/extension-v2` as an unpacked extension from the browser's extensions page with developer mode enabled. The packaged extension has the fixed ID `bkohdheeooefhmnfchndkfojinokmhjc`. The packaging command requires a fresh output directory.

Start the relay in PowerShell:

```powershell
$env:V2_ALLOWED_ORIGINS = "chrome-extension://bkohdheeooefhmnfchndkfojinokmhjc"
npm start --prefix server
```

Start the Windows guest in another terminal from the repository root:

```powershell
dotnet run --project .\azarSkip.UI\azarSkip.UI\azarSkip.UI.csproj
```

Open the extension on an authorized Azar tab, choose **Open session**, create a session and paste its invitation into the Windows guest. Explicitly grant the guest the required permissions. Keep the host session page open. Both clients default to `wss://relay-azar.jimmy-marley.space/v2`. Before creating or joining a local session, set the server address in each client's advanced settings to `ws://127.0.0.1:4051/v2`.

The relay binds to loopback; it is not configured for public internet access. A relay acknowledgement indicates a queued request, not completion of an action on the third-party site. See the [relay guide](../server/v2/README.md) for reconnection, permissions and optional integration requirements.

## Source layout

| Path | Responsibility |
| --- | --- |
| `azarSkip.UI/` | Windows guest, session transport, presentation and preferences |
| `extension/` | Chromium host workspace, content scripts and local integrations |
| `server/v2/` | Local relay, session authorization and OBS source |
| `website/` | Static English and French landing pages |
| `Installer/` | Windows installer, candidate build and smoke tests |
| `tests/`, `server/tests/`, `tools/` | Integration tests, packaging and release verification |
| `.circleci/`, `tools/auto-labeler/` | CI and repository automation |

## Build from source

On Windows, install the .NET 10 SDK. From the repository root:

```powershell
dotnet build .\azarSkip.UI\azarSkip.UI.slnx -c Release
```

### Windows installer

Install .NET 10 and Inno Setup 6.7.4, then run from a fresh checkout in PowerShell:

```powershell
.\Installer\build-v2.ps1
```

The setup and SHA-256 checksum are generated under `dist/windows-v2`. The local candidate version comes from `Installer/v2-version.txt`; automated release builds use the allocated version. All builds compile the same Windows application. CI inspects the published assembly to prevent reintroduction of historical windows, transport, credentials or updater code. Existing v2 install identity and preferences are preserved. No installer is signed or published by this step.

Full CI validation produces browser extension and Windows ZIP build artifacts; scoped PR jobs may omit unaffected artifacts. For an actual Windows installer build and install/start/reinstall/uninstall smoke test, trigger the CircleCI pipeline with boolean parameter `build-installer: true` (uses Windows machine credits). Run the local smoke script only with a disposable test user without an existing preview installation:

```powershell
.\Installer\smoke-v2.ps1 -OutputDir .\dist\windows-v2
```

The checksum is for integrity comparison, not publisher authentication. The application checks signed stable metadata by default, with explicit opt-in to the preview feed, and opens the setup wizard after explicit confirmation and installer verification. [Release trust and promotion](../Installer/updates.md) describes offline signing, same-artifact promotion and forward rollback. Generated installers belong in `dist/` and must not be committed.

## Chromium package

Run `node tools/package-extension.cjs` from the repository root. The packaging command requires a fresh `dist/extension-v2` directory. Load it as an unpacked extension. The retired manifest and scripts are removed from the current source tree.

The [relay guide](../server/v2/README.md) covers local pairing and optional integrations. The original server repository retains its pre-monorepo history; server licensing remains a publication blocker.

## Landing page

Serve the static site from the repository root and open `http://localhost:8000/`. The French page is linked in the main navigation.

```sh
python3 -m http.server 8000 --directory website
python3 .circleci/check_website.py
```

Build the distributable website with current published release data (requires the read-only GitHub metadata token in the environment):

```sh
python3 .circleci/build_website.py --output dist/website
python3 -m http.server 8000 --directory dist/website
```

The build selects stable Windows and extension releases independently, embeds versioned download and checksum links, and renders escaped release notes. The source pages link to GitHub when served without the build. The generated output includes canonical URLs, language alternatives, a sitemap and robots.txt. CircleCI stores the generated website as the `website` artifact of `validate-website`. Keep both pages in sync when editing copy or links. If the product icon changes, copy `extension/icons/icon128.png` to `website/assets/logo.png`. A separate copy lets the site be served from its own directory.

### GitHub Pages deployment

CircleCI deploys the generated site to the dedicated `gh-pages` branch when `AZAR_WEBSITE_DEPLOY_ENABLED=true`. Configure the `azarremote-pages` context with `GH_PAGES_TOKEN` (repository-scoped Contents: Read and write). Restrict the context to this project and main pipelines without SSH. The deployment job requires a public repository, a validated current main revision and successful applicable release publication jobs. It rebuilds the site from the current release list after publication rather than reusing the pre-publication validation artifact.

Use **Settings → Pages → Deploy from a branch → gh-pages / (root)** after the branch has been created. The branch contains only generated site files; normal fast-forward pushes preserve its history. The deployment branch does not trigger another CircleCI validation pipeline. Keep release signing credentials out of the website context.

## Validation

Server validation audits the locked npm dependencies with `npm audit --prefix server --audit-level=high`. Windows validation and native installer builds enable NuGet Audit for direct and transitive packages. High and critical findings, or unavailable NuGet audit data, fail the build; lower-severity findings remain visible. Resolve advisories through reviewed dependency updates, not automatic forced upgrades or suppressed warnings. These checks do not replace review of the runtime, container image, installer tooling or source history.

Run from the repository root, with Node.js 22 and the .NET 10 SDK:

```sh
node tools/check-extension.cjs
node --test tools/release-promotion.test.cjs
node --test tools/auto-labeler/worker.test.mjs
python3 -m unittest discover -s .circleci -p 'test_*.py'
npm ci --prefix server
npm test --prefix server
dotnet run --project tests/GuestSession.Integration -c Release -- server/v2/server.cjs
```

CircleCI reports `validate-extension`, `validate-server`, `validate-windows`, `validate-website`, `validate-pr-title` and `validate-update-label`. Application validation is scoped to changed inputs on PRs; `main` and pipelines with `full-validation: true` run all application jobs. See [repository governance](governance.md). The Windows job builds the WPF application, exercises the guest transport against the real Node relay, checks update verification and inspects the distribution assembly. The optional `validate-installer` job runs on Windows. Cross-compilation and protocol tests are not a substitute for a real browser and desktop usability test.

Keep build outputs out of Git. Do not deploy or publish from a development branch. See [release trust and promotion](../Installer/updates.md) and the [security audit](publication-audit.md).
