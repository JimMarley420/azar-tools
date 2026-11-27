# Preview update trust

Private preview builds have no update authority configured by default. Provision a dedicated RSA 3072 or 4096-bit signing key offline, keep the private key outside this repository and CI, and back it up securely. Only the public key is embedded in the client. Do not share the private key or use a test key for distribution.

Configure the build environment variables `V2UpdateBaseUrl` (an HTTPS directory URL ending in /, without credentials, query or fragment) and `V2UpdatePublicKey` (base64 DER SubjectPublicKeyInfo, not PEM). The .NET project embeds these as assembly metadata in `V2Distribution=true` builds. Normal CI previews omit both, so checking is disabled. A new trusted client build is required to change these values. Never obtain a replacement trust key from the update endpoint.

After native installer validation, sign the exact setup artifact offline:

```sh
node tools/sign-preview.cjs /path/to/AzarRemote-2.0.0-preview.1-Setup.exe /offline/private-key.pem /path/to/preview.json
```

The signer reads the version from Installer/v2-version.txt. It signs the exact UTF-8 JSON payload with RSA-PSS SHA-256 (32-byte salt), wraps the payload and signature in base64 JSON, and expires metadata after three days. Uploading artifacts is outside this step. The configured HTTPS directory must serve preview.json and the exact installer filename without redirects. The client verifies the signature, schema, product, preview channel, expiry, monotonic preview version, byte length and SHA-256. It bounds metadata and installer transfers and rejects redirects. It writes a random partial file, removes failed downloads and never overwrites an existing installer. It does not execute downloaded programs; the user opens the verified file manually.

This authenticates the artifact against the embedded trust root, not Windows Authenticode. Metadata expiry limits replay but does not prevent withholding newer updates or replay of a still-valid newer-than-installed release. Stable channel, key rotation/revocation, promotion and rollback procedures require separate review before public distribution. No endpoint is configured or deployed by this change.
