<p align="center">
  <img src="extension/icons/icon128.png" width="76" alt="">
</p>

<h1 align="center">Azar Remote</h1>

<p align="center">Share control of your Azar session with friends.</p>

<p align="center">
  <strong>English</strong> · <a href="README.fr.md">Français</a>
</p>

<p align="center">
  <a href="docs/development.md#local-setup">Local setup</a> ·
  <a href="docs/development.md">Development</a> ·
  <a href="https://github.com/JimMarley420/azar-tools/issues">Issues and suggestions</a>
</p>

## About

Azar Remote pairs a Chromium extension with a Windows application. The host creates a session in the browser and invites guests, who can request selected actions from their desktop.

The host chooses what each guest can do and can pause control or revoke access at any time.

- Single-use invitations and automatic reconnection after a brief connection loss.
- Permission-based controls to start, stop or skip a conversation.
- Private messages to the host, with optional local speech playback.
- Optional Spotify playback and track requests, subject to host approval.
- Local audio output selection and a local OBS status marker.
- Compact Windows mode, with English and French interfaces.

The v2 clients do not collect partner IP addresses or location, read third-party chat or transmit media streams.

## Availability

Azar Remote v2 is in private development. No public installer or browser-store release is available. The development relay runs locally; see [local setup](docs/development.md#local-setup) for testing the extension and Windows application together.

## Documentation

[Build from source](docs/development.md#build-from-source) · [Relay protocol](server/v2/README.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

Built with C#, .NET 10, WPF, Chromium and Node.js. The original desktop and extension source is licensed under [Apache 2.0](LICENSE.txt); imported server licensing remains subject to [publication review](docs/publication-audit.md).

Independent project, not affiliated with Azar, Spotify or OBS.
