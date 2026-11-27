# Development and packaging

On Windows, install the .NET 10 SDK. From the repository root:

```powershell
dotnet build .\azarSkip.UI\azarSkip.UI.slnx -c Release
```

### Private Windows preview

Install .NET 10 and Inno Setup 6.7.4, then run from a fresh checkout in PowerShell:

```powershell
.\Installer\build-v2.ps1
```

The setup and SHA-256 checksum are generated under `dist/windows-v2`. The immutable candidate version comes from `Installer/v2-version.txt`; the preview uses a separate install identity, directory and preferences from the legacy application. The v2 distribution build excludes the legacy windows, transport, credential storage and updater at compile time; CI inspects the published assembly. The default developer build retains legacy maintenance access. The original installer script is unchanged for private maintenance. No installer is signed or published by this step.

The regular CI produces private Chromium and Windows ZIP previews. For an actual Windows installer build and install/start/reinstall/uninstall smoke test, trigger the CircleCI pipeline with boolean parameter `build-installer: true` (uses Windows machine credits). Run the local smoke script only with a disposable test user without an existing preview installation:

```powershell
.\Installer\smoke-v2.ps1 -OutputDir .\dist\windows-v2
```

The checksum is for integrity comparison, not publisher authentication. The application checks signed stable metadata by default, with explicit opt-in to the preview feed, and saves a verified installer without executing it. [Release trust and promotion](../Installer/updates.md) describes offline signing, same-artifact promotion and forward rollback. Distribution remains private pending the release gates. Generated installers belong in `dist/` and must not be committed.

The v2 extension can be inspected independently. Run the syntax, manifest and isolation checks with Node.js 22:

```sh
node tools/check-extension.cjs
node tools/package-extension.cjs
```

Load `dist/extension-v2` as an unpacked extension. The packaging command requires a fresh output directory. Disable the previously installed legacy extension before testing v2. Legacy source is retained for private maintenance, with its original configuration archived as `extension/manifest.legacy.json`; it is excluded from the v2 package.

Run the server's local integration tests with Node.js 22:

```sh
cd server
npm ci
npm test
```

See [server setup](../server/README.md) for details. A normal checkout contains all source components; no submodule setup is needed. The original server repository retains the pre-monorepo history. The Apache license statement below applies to the original client and extension; server licensing must be confirmed before public distribution.

## Validation

Run from the repository root, with Node.js 22 and the .NET 10 SDK:

```sh
node tools/check-extension.cjs
node --test tools/release-promotion.test.cjs
npm ci --prefix server
npm test --prefix server
dotnet run --project tests/GuestSession.Integration -c Release -- server/v2/server.cjs
```

CircleCI requires `validate-extension`, `validate-server` and `validate-windows`. The Windows job builds the WPF application, exercises the guest transport against the real Node relay, checks update verification and inspects the distribution assembly. The optional `validate-installer` job runs on Windows. Cross-compilation and protocol tests are not a substitute for a real browser and desktop usability test.

Keep build outputs out of Git. Do not deploy or publish from a development branch. See the [release plan](v2-plan.md) and [publication blockers](publication-audit.md).
