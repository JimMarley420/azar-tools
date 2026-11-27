# Azar Remote

A Windows desktop application and Chromium extension for sharing selected session controls with trusted friends.

**Development status:** private legacy application, undergoing a v2 redesign. Not ready for public distribution. The current protocol and hosted service are intended for trusted users only.

## Components

- `azarSkip.UI/`: WPF desktop application (.NET 10).
- `extension/`: Chromium Manifest V3 extension.
- `Installer/`: Inno Setup installer.
- `server/`: pinned Git submodule for the [WebSocket server](https://github.com/JimMarley420/azar-tools-server).

## Development

On Windows, install the .NET 10 SDK. From the repository root:

```powershell
dotnet build .\azarSkip.UI\azarSkip.UI.slnx -c Release
```

To build an installer locally, install Inno Setup 6 and run `Installer/build.ps1` in PowerShell. Generated installers belong in `dist/` and must not be committed.

The extension can be inspected independently. Run the syntax and manifest checks with Node.js 22:

```sh
node tools/check-extension.cjs
```

The server is maintained separately. Its submodule revision is a compatibility snapshot, not necessarily the latest server commit.

## v2 development

See [the release plan](docs/v2-plan.md). Keep the repositories private until the publication gates have been met. Existing third-party integrations are not endorsed by the respective platforms.

## License

The desktop and extension source is licensed under [Apache 2.0](LICENSE.txt).
