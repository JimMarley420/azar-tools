<p align="center"><img src="extension/icons/icon128.png" width="84" alt="Azar Remote"></p>
<h1 align="center">Azar Remote</h1>
<p align="center">Share selected Azar session controls with friends.</p>

<p align="center"><strong>English</strong> · <a href="README.fr.md">Français</a></p>
<p align="center">
  <a href="https://github.com/JimMarley420/azar-tools/releases/latest"><img alt="Windows release" src="https://img.shields.io/github/v/release/JimMarley420/azar-tools?filter=v%2A&amp;label=Windows&amp;style=flat-square"></a>
  <a href="https://github.com/JimMarley420/azar-tools/releases"><img alt="Extension release" src="https://img.shields.io/github/v/release/JimMarley420/azar-tools?filter=extension-v%2A&amp;label=Extension&amp;style=flat-square"></a>
  <a href="https://relay-azar.jimmy-marley.space/healthz"><img alt="Relay server status" src="https://img.shields.io/website?url=https%3A%2F%2Frelay-azar.jimmy-marley.space%2Fhealthz&amp;label=Relay%20server&amp;up_message=healthy&amp;down_message=unavailable&amp;up_color=brightgreen&amp;down_color=red&amp;style=flat-square&amp;cacheSeconds=300"></a>
  <a href="LICENSE.txt"><img alt="License" src="https://img.shields.io/badge/license-AGPL--3.0-lightgrey?style=flat-square"></a>
  <a href="https://github.com/JimMarley420/azar-tools/releases"><img alt="Downloads" src="https://img.shields.io/github/downloads/JimMarley420/azar-tools/total?style=flat-square"></a>
</p>
<p align="center">
  <strong><a href="https://github.com/JimMarley420/azar-tools/releases/latest">Download for Windows</a></strong> ·
  <a href="https://github.com/JimMarley420/azar-tools/releases">Browser extension</a> ·
  <a href="https://jimmarley420.github.io/azar-tools/">Website</a> ·
  <a href="https://github.com/JimMarley420/azar-tools/wiki">Wiki</a> ·
  <a href="https://github.com/JimMarley420/azar-tools/issues">Issues and suggestions</a>
</p>

## About

Azar Remote is designed for [Azar on the web (azarlive.com)](https://azarlive.com/). It connects a browser host to Windows guests. The host creates a session and shares a single-use invitation. Guests can request only the actions that the host authorizes.

| Component | Role | Download |
| --- | --- | --- |
| Windows application | Guest · Windows 10/11 x64 | [EXE](https://github.com/JimMarley420/azar-tools/releases/latest) |
| Browser extension | Host · Manifest V3 | [ZIP](https://github.com/JimMarley420/azar-tools/releases) |

Both components have independent releases. Extension tags begin with `extension-v`; Windows tags begin with `v`.

## Features

- Start, stop and skip controls with individual guest permissions.
- Single-use invitations, pause, revocation and automatic reconnection.
- Private messages and optional local speech playback.
- Spotify playback and track requests, subject to host approval.
- Local tab audio output selection and OBS session indicator.
- Compact Windows mode, light and dark themes, French and English.

## Installation

### Host — browser extension

1. Download `AzarRemote-Extension-<version>.zip` from an extension release and extract it into a dedicated folder.
2. Open the browser’s extensions page, enable developer mode and load the unpacked folder.
3. Open [azarlive.com](https://azarlive.com/) in your browser, launch the extension, create a session and share an invitation privately. Keep the session page open.

### Guest — Windows

1. Download `AzarRemote-<version>-Setup.exe` from the latest stable Windows release and run the setup wizard.
2. Open Azar Remote and enter the invitation supplied by the host.

The host grants permissions individually. Guests cannot use controls that have not been granted.

## Updates

**Windows:** Azar Remote checks the stable channel at startup and offers a manual check in About. It verifies the signed update metadata and the installer before opening setup with your consent.

**Extension:** when notified of an update, end the session, back up the existing extension folder, extract the new ZIP into that folder and replace the files. Reload the existing extension without uninstalling it.

Release packages include SHA-256 checksum files. See the [release history](https://github.com/JimMarley420/azar-tools/releases) for changes.

## Privacy and security

Azar Remote does not collect conversation partners’ IP addresses or locations, read their Azar chat, or relay camera and microphone streams. Guests join with no permissions by default. See the [security policy](SECURITY.md) for vulnerability reporting.

## Development

| Directory | Purpose |
| --- | --- |
| `azarSkip.UI/` | C# · .NET 10 · WPF |
| `extension/` | JavaScript · Manifest V3 |
| `server/v2/` | Node.js · WebSocket relay |
| `website/` | English and French website |
| `Installer/` | Inno Setup |
| `.circleci/` | CI/CD |

[Documentation](https://github.com/JimMarley420/azar-tools/wiki) · [Build from source](CONTRIBUTING.md#build-from-source) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

Original project code is licensed under [GNU AGPL v3.0 only](LICENSE.txt). Third-party licenses remain applicable. The original logo and official branding are reserved separately; see [project notice](PROJECT-NOTICE.txt). Corresponding source and build instructions are available from the matching release tag. For alternative commercial licensing, contact the maintainer; separate terms require an agreement with the relevant rights holders. Earlier distributions retain their original license terms.

Independent project, not affiliated with Azar, Spotify or OBS.
