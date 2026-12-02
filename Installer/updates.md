# Windows update and distribution contract

The Wiki covers [installation and compatibility](https://github.com/JimMarley420/azar-tools/wiki/Installation), [building and smoke testing](https://github.com/JimMarley420/azar-tools/wiki/Development#windows-installers), and [CircleCI release operations](https://github.com/JimMarley420/azar-tools/wiki/CI-and-releases). Use the CircleCI workflow for publication, prerelease promotion, renewal and recovery. The per-file signing helper is used by those jobs and the tests. Running it directly does not verify the full approval or publish a release.

| Architecture | RID | Installer | Stable manifest | Preview manifest |
| --- | --- | --- | --- | --- |
| x64 | `win-x64` | `AzarRemote-<version>-Setup.exe` | `stable.json` | `preview.json` |
| x86 | `win-x86` | `AzarRemote-<version>-Setup_x86.exe` | `stable_x86.json` | `preview_x86.json` |
| ARM64 | `win-arm64` | `AzarRemote-<version>-Setup_arm64.exe` | `stable_arm64.json` | `preview_arm64.json` |

[The architecture configuration](architectures.json) supplies the runtime IDs, suffixes, installer restrictions and expected PE machine values. Each Windows release uses one tag and publishes `SHA256SUMS.txt` for all three installers. The browser extension is published separately under `extension-v*`. Historical releases retain their original checksums and bundled extension assets. The [release layout marker](release-layout.json) identifies the compact layout in the immutable release source. The x64 names, per-user Inno Setup AppId and update format support in-place upgrades from earlier x64 releases.

## Signed schema 2

The envelope contains a base64 `payload` and `signature`. The signature is RSA-PSS with SHA-256. The update public key is embedded from `V2UpdatePublicKey`. The signed fields are `schema`, `product`, `channel`, `version`, `source`, `size`, `sha256`, `expires`, `policy` and `minimum_supported_version`. The product is `AzarRemote-` plus the RID. The product and version together determine the canonical installer name. Schema 2 keeps its existing x64 fields and signing key.

The client selects the manifest using `RuntimeInformation.ProcessArchitecture`. It checks the signature, product, channel, canonical versioned GitHub assets, size and digest, and verifies the installer bytes before launching setup. Manifests are signed for three days. A client rejects expired metadata and expiry more than seven days ahead of its clock. GitHub downloads follow at most one HTTPS redirect to an allowed release asset host. An unavailable or invalid architecture update fails without using an installer from another architecture.

**The project signs update metadata.** The build pipeline does not Authenticode-sign the executable or installer. Manual downloads can be checked against the published SHA-256. The in-app flow asks for confirmation, reports progress in a dedicated window, verifies the installer, waits for the installed process to exit, installs silently and restarts only after verifying the installed version. Manually launched installers remain interactive. Cancellation during download leaves the installed application usable; installation failure must not report success or restart automatically.

## Minimum version and local history

Stable and preview history are stored separately using Windows DPAPI CurrentUser. Existing x64 policy files and entropy are retained. Installer size and digest are pinned per architecture. Within a channel, the observed version and policy are checked across architectures. The stable minimum cannot decrease. Preview policy does not affect the saved stable minimum.

If the installed version is below the saved stable minimum, the app blocks joining sessions. A missing file with its initialization marker intact fails closed. This history limits rollback on that Windows account. It cannot prevent an account owner from replacing the app or restoring all local state, or a server from withholding new updates.

See [update and installer troubleshooting](https://github.com/JimMarley420/azar-tools/wiki/Troubleshooting#updates-and-setup) and [release recovery](https://github.com/JimMarley420/azar-tools/wiki/CI-and-releases#release-recovery).
