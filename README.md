<p align="center">
  <img src="extension/icons/icon128.png" width="76" alt="">
</p>

<h1 align="center">Azar Remote</h1>

<p align="center">Share control of your Azar session with friends.</p>

<p align="center">
  <strong>English</strong> · <a href="README.fr.md">Français</a>
</p>

<p align="center">
  <strong><a href="https://github.com/JimMarley420/azar-tools/releases">Downloads</a></strong> ·
  <a href="docs/development.md">Development</a> ·
  <a href="https://github.com/JimMarley420/azar-tools/issues">Issues and suggestions</a>
</p>

## About

Azar Remote pairs a browser extension with a Windows application. The host creates a session in the browser and invites guests, who can request selected actions from their desktop.

The host chooses what each guest can do and can pause control or revoke access at any time.

- Single-use invitations and automatic reconnection after a brief connection loss.
- Permission-based controls to start, stop or skip a conversation.
- Private messages to the host, with optional local speech playback.
- Optional Spotify playback and track requests, subject to host approval.
- Local audio output selection and a local OBS status marker.
- Compact Windows mode, with English and French interfaces.

Azar Remote's clients do not collect partner IP addresses or location, read third-party chat or transmit media streams.

## Installation

Download the packages from [GitHub Releases](https://github.com/JimMarley420/azar-tools/releases).

- **Host:** extract the browser extension ZIP into a dedicated directory and load that directory as an unpacked extension from the browser's extensions page.
- **Guest:** download the Windows installer and complete the setup wizard.

The host creates a session from their Azar tab and shares an invitation code with the guest. The guest can use only the controls granted by the host.

### Updating the browser extension

When an update is available, the extension displays the installed and available versions with a link to the ZIP. End any active session, back up the existing extension directory, extract the new ZIP into that directory and replace the files. Reload the existing extension from the browser's extensions page (do not remove and reinstall it). The release includes a SHA-256 checksum for manual integrity verification.

## Documentation

[Build from source](docs/development.md#build-from-source) · [Relay protocol](server/v2/README.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

Built with C#, .NET 10, WPF, Chromium and Node.js. The original desktop and extension source is licensed under [Apache 2.0](LICENSE.txt); imported server licensing remains subject to [publication review](docs/publication-audit.md).

Independent project, not affiliated with Azar, Spotify or OBS.
