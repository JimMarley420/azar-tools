# Azar Remote

A Windows desktop application and Chromium extension for sharing selected session controls with trusted friends.

**Development status:** private legacy application, undergoing a v2 redesign. Not ready for public distribution. The current protocol and hosted service are intended for trusted users only.

## Components

- `azarSkip.UI/`: WPF desktop application (.NET 10).
- `extension/`: Chromium Manifest V3 extension.
- `Installer/`: Inno Setup installer.
- `server/`: Node.js WebSocket server and OBS overlays.

## Development

On Windows, install the .NET 10 SDK. From the repository root:

```powershell
dotnet build .\azarSkip.UI\azarSkip.UI.slnx -c Release
```

To build an installer locally, install Inno Setup 6 and run `Installer/build.ps1` in PowerShell. Generated installers belong in `dist/` and must not be committed.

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

See [server setup](server/README.md) for details. A normal checkout contains all source components; no submodule setup is needed. The original server repository retains the pre-monorepo history. The Apache license statement below applies to the original client and extension; server licensing must be confirmed before public distribution.

## v2 development

See [the release plan](docs/v2-plan.md). Keep the repository private until the publication gates have been met. Existing third-party integrations are not endorsed by the respective platforms.

## License

The desktop and extension source is licensed under [Apache 2.0](LICENSE.txt).
