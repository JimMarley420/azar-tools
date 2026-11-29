# Contributing

Use a branch from `main` and open a focused pull request. Write code, commits and PRs in English; keep the French and English interfaces in sync.

## Pull requests

- Use Conventional Commits for PR titles.
- Include a regression test for changes to protocol, authorization or update verification.
- Windows distribution changes need one maintainer-assigned update label: `update: optional`, `update: recommended` or `update: required`. Other changes do not.
- Wait for `validate-pr-title`, `validate-update-label` and `validate-applications` before merging.

See the [development guide](https://github.com/JimMarley420/azar-tools/wiki/Development) and [CI and releases](https://github.com/JimMarley420/azar-tools/wiki/CI-and-releases).

## Build from source

Windows, .NET 10 SDK, Node.js 22, Python 3 and Inno Setup 6.7.4.

From the repository root:

```powershell
npm ci --prefix server
node tools/package-extension.cjs
dotnet build .\azarSkip.UI\azarSkip.UI.slnx -c Release
.\Installer\build-v2.ps1
```

The extension is generated in `dist/extension-v2`; use a fresh output directory. The default x64 setup and checksum are generated in `dist/windows-v2`. Pass `-Architecture x86` or `-Architecture arm64` for a single target, or `-Architecture all -OutputDir dist/windows-all` for three architecture subdirectories. All packages include the .NET runtime. Local builds do not publish releases or sign update metadata. See [release verification](Installer/updates.md).

For a local session, load the unpacked extension, start the relay and run the guest in another terminal:

```powershell
$env:V2_ALLOWED_ORIGINS = "chrome-extension://bkohdheeooefhmnfchndkfojinokmhjc"
npm start --prefix server
```

```powershell
dotnet run --project .\azarSkip.UI\azarSkip.UI\azarSkip.UI.csproj
```

Set both clients' server address to `ws://127.0.0.1:4051/v2`. See the [relay protocol](server/v2/README.md).

## Tests

```sh
node tools/check-extension.cjs
npm test --prefix server
node --test tools/release-promotion.test.cjs
node --test tools/auto-labeler/worker.test.mjs
python -m unittest discover -s .circleci -p 'test_*.py'
dotnet run --project tests/GuestSession.Integration -c Release -- server/v2/server.cjs
```

Use a disposable Windows account for installer smoke tests. CircleCI packages all targets on one x64 worker and verifies x64 and WOW64 startup, ARM64 payloads and incompatible-host rejection. Run the ARM64 smoke test on native ARM64 before approving a prerelease. Do not commit build outputs, credentials or logs containing personal data.

## License

Contributions are licensed under AGPL-3.0-only. You retain copyright in your contributions. Disclose third-party code and resources and retain their notices. See [PROJECT-NOTICE.txt](PROJECT-NOTICE.txt) for branding rights.

Report security issues according to [SECURITY.md](SECURITY.md).
