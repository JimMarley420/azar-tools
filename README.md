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
  <strong><a href="https://jimmarley420.github.io/azar-tools/#downloads">Download for Windows</a></strong> ·
  <a href="https://github.com/JimMarley420/azar-tools/releases">Browser extension</a> ·
  <a href="https://jimmarley420.github.io/azar-tools/">Website</a> ·
  <a href="https://github.com/JimMarley420/azar-tools/wiki">Wiki</a> ·
  <a href="https://github.com/JimMarley420/azar-tools/issues">Issues and suggestions</a>
</p>

## Your first session

Open [Azar](https://azarlive.com/) in Chrome or Edge and send a friend a single-use invitation from the extension. They paste it into the Windows app. You choose which controls they can use. Multi-architecture releases include x64, x86 and ARM64 installers with .NET 10. Windows 11 itself is 64-bit only.

[Installation guide](https://github.com/JimMarley420/azar-tools/wiki/Installation) · [All screenshots](https://jimmarley420.github.io/azar-tools/#screenshots)

![Skip, Start and End are available in the connected guest’s window.](website/assets/screenshots/guest-session.png)

## Features

- Start, stop, skip and country selection with individual guest permissions.
- Single-use invitations, pause, revocation and automatic reconnection.
- Private messages and optional local speech playback.
- Spotify playback and track requests, subject to host approval.
- Local tab audio output selection and OBS session indicator.
- Compact Windows mode, light and dark themes, French and English.

## Updates

Azar Remote checks stable updates at startup. It verifies signed metadata and the installer for the running architecture. After you confirm, the app verifies the download, installs silently and restarts after verifying the installed version. Update the architecture-independent extension by replacing its files with the new ZIP and reloading it. [Update guide and checksums](https://github.com/JimMarley420/azar-tools/wiki/Updates)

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

[Build and test](https://github.com/JimMarley420/azar-tools/wiki/Development) · [CI and releases](https://github.com/JimMarley420/azar-tools/wiki/CI-and-releases) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

Original project code is licensed under [GNU AGPL v3.0 only](LICENSE.txt). Third-party licenses remain applicable. The original logo and official branding are reserved separately; see [project notice](PROJECT-NOTICE.txt). Corresponding source and build instructions are available from the matching release tag. For alternative commercial licensing, contact the maintainer; separate terms require an agreement with the relevant rights holders. Earlier distributions retain their original license terms.

Independent project, not affiliated with Azar, Spotify or OBS.
