<p align="center">
  <img src="extension/icons/icon128.png" width="76" alt="">
</p>

<h1 align="center">Azar Remote</h1>

<p align="center">Share selected session controls with people you trust.</p>

<p align="center">
  <a href="README.md">English</a> · <a href="README.fr.md">Français</a>
</p>

> **Private development preview.** No public release is available. The v2 relay is intended for local testing, and distribution remains subject to the [publication review](docs/publication-audit.md).

## How it works

The host opens the Chromium extension on an Azar tab and creates a session. A guest joins from the Windows application using a short-lived, single-use invitation. The host chooses which actions each guest can request, and can pause control or remove a guest at any time.

| Component | Role |
| --- | --- |
| [Chromium extension](extension/) | Host workspace, invitations, permissions and optional local integrations |
| [Windows application](azarSkip.UI/) | Guest session, permitted controls and connection status |
| [Node.js relay](server/v2/) | Ephemeral sessions, capability checks and reconnect handling |

The relay does not confirm that a requested action was completed on the third-party site. It confirms delivery to the host only.

Optional features include private guest-to-host messages, host-initiated local speech, host-approved Spotify requests, local audio output selection and a small local OBS status marker. These are not required for a session. The v2 extension does not collect partner IP addresses or geolocation, scrape third-party chat or relay media streams.

## Local testing

Requirements: Node.js 22, .NET 10 SDK, Windows for the desktop application, and a Chromium browser.

From the repository root:

```sh
npm ci --prefix server
node tools/package-extension.cjs
```

Load `dist/extension-v2` as an unpacked extension from the browser's extensions page with developer mode enabled. Disable any separate legacy extension. Copy the new extension ID.

On PowerShell:

```powershell
$env:V2_ALLOWED_ORIGINS = "chrome-extension://YOUR_EXTENSION_ID"
npm run start:v2 --prefix server
```

In another terminal, build and start the guest client:

```powershell
dotnet run --project .\azarSkip.UI\azarSkip.UI\azarSkip.UI.csproj -p:V2Distribution=true
```

Open the extension on an Azar tab, choose **Open session**, create a session, then paste its invitation into the guest application. Both clients use the local relay at `ws://127.0.0.1:4051/v2`. Keep the host session page open.

The local relay binds to loopback. Do not expose it directly to the internet. See the [protocol and integration guide](server/v2/README.md) for origins, permission behavior and module limitations.

## Build and test

See [development and packaging](docs/development.md) for tests, private Windows installer builds and CircleCI jobs. [Release trust and promotion](Installer/updates.md) covers signed update metadata, manual promotion and recovery.

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a change. Report vulnerabilities privately using [SECURITY.md](SECURITY.md). Never include invitations, tokens, private messages, third-party personal data or unredacted logs in issues.

## License and affiliation

The original desktop and extension source is licensed under [Apache 2.0](LICENSE.txt). Rights to the imported server code and branding must be confirmed before public distribution. This project is independent and is not endorsed by Azar, Spotify or OBS. Third-party platform permissions and terms still apply.
