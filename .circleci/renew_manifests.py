"""Renew the active signed update manifests without changing release artifacts."""
import os
from pathlib import Path
import subprocess
import tempfile
import time

from release_candidate import (
    API, UPLOAD, StaleMain, asset_identity, download_installer, download_manifest,
    exact_main, file_digest, manifest_asset, reconciled_releases,
    release_identity, request, require_release_repo, signer, signing_key,
    tag_versions, verified_manifests, verified_release, verify_remote_asset, version,
)
from windows_distribution import LEGACY, installer_name, manifest_name

RENEW_BEFORE = 48 * 3600


def active_releases(releases, tags):
    indexed = {}
    for release in releases:
        tag = release["tag_name"]
        if release["draft"] or not tag.startswith("v"):
            raise ValueError("Unexpected release in Windows ledger")
        numeric = version(tag[1:])
        if numeric in indexed or numeric not in tags:
            raise ValueError("Duplicate or missing release tag")
        indexed[numeric] = release
    if set(indexed) != set(tags):
        raise ValueError("Unaccounted Windows release tags")
    if not indexed:
        return []
    stable = max((n for n, r in indexed.items() if not r["prerelease"]), default=None)
    newest = max(indexed)
    targets = [(indexed[stable], stable, "stable")] if stable is not None else []
    if indexed[newest]["prerelease"]:
        targets.append((indexed[newest], newest, "preview"))
    return targets


def same_artifact(first, second):
    if ({k: v for k, v in first.items() if k != "expires"} !=
            {k: v for k, v in second.items() if k != "expires"}):
        raise ValueError("Renewal changed signed release identity or policy")


class ManifestRenewal:
    def __init__(self, release, numeric, channel, tags, architecture=LEGACY):
        self.release = release
        self.numeric = numeric
        self.channel = channel
        self.tags = tags
        self.architecture = architecture
        self.canonical = manifest_name(channel, architecture)
        self.stage = manifest_name(channel, architecture, "-renewal")
        self.backup = manifest_name(channel, architecture, "-previous")
        self.url = API + "/releases/" + str(release["id"])

    def confirm(self):
        require_release_repo()
        if tag_versions() != self.tags:
            raise ValueError("Release tags changed during renewal")
        if release_identity(request(self.url)) != release_identity(self.release):
            raise ValueError("Release changed during renewal")

    def assets(self):
        asset_identity(self.release)
        return {asset["name"]: asset for asset in self.release["assets"]}

    def verify(self, asset):
        return verified_release(self.release, self.numeric, self.tags, self.channel, asset=asset,
                                architecture=self.architecture)

    def rename(self, asset, name):
        self.confirm()
        result = request(API + "/releases/assets/" + str(asset["id"]), "PATCH", {"name": name})
        if result["id"] != asset["id"]:
            raise ValueError("Renamed asset identity changed")
        verify_remote_asset(result, name, {"size": asset["size"], "sha256": asset["digest"].removeprefix("sha256:")})
        self.release = {**self.release, "assets": [result if a["id"] == asset["id"] else a for a in self.release["assets"]]}
        self.confirm()

    def delete(self, asset):
        self.confirm()
        request(API + "/releases/assets/" + str(asset["id"]), "DELETE")
        self.release = {**self.release, "assets": [a for a in self.release["assets"] if a["id"] != asset["id"]]}
        self.confirm()

    def recover(self):
        assets = self.assets()
        current, staged, backup = (assets.get(name) for name in (self.canonical, self.stage, self.backup))
        if not current and not backup:
            raise ValueError("Missing original signed manifest")
        if current and backup and staged:
            raise ValueError("Ambiguous manifest renewal state")
        # A failed GitHub upload can leave an empty starter asset.
        if staged and staged.get("state") == "starter" and staged.get("size") == 0 and staged.get("digest") is None:
            self.verify(current or backup)
            self.delete(staged)
            staged = None
        if current and backup:
            old, new = self.verify(backup), self.verify(current)
            same_artifact(old, new)
            if new["expires"] <= old["expires"]:
                raise ValueError("Replacement manifest does not extend expiry")
            self.delete(backup)
            return
        if backup:
            old = self.verify(backup)
            if staged:
                new = self.verify(staged)
                same_artifact(old, new)
                if new["expires"] <= old["expires"]:
                    raise ValueError("Staged manifest does not extend expiry")
                self.rename(staged, self.canonical)
                self.delete(backup)
            else:
                self.rename(backup, self.canonical)
            return
        if staged:
            old, new = self.verify(current), self.verify(staged)
            same_artifact(old, new)
            if new["expires"] <= old["expires"]:
                raise ValueError("Staged manifest does not extend expiry")
            self.rename(current, self.backup)
            self.rename(staged, self.canonical)
            self.delete({**current, "name": self.backup})

    def renew(self):
        self.recover()
        current = self.assets()[self.canonical]
        signed = self.verify(current)
        if signed["expires"] > int(time.time()) + RENEW_BEFORE:
            print("Manifest still fresh:", self.release["tag_name"], self.channel)
            return
        with tempfile.TemporaryDirectory() as directory, signing_key() as key:
            root = Path(directory)
            setup = root / installer_name(signed["version"], self.architecture)
            download_installer(manifest_asset(self.release, setup.name), setup, signed)
            previous = root / self.canonical
            previous.write_bytes(download_manifest(current))
            staged = root / self.stage
            signer("renew" if self.channel == "stable" else "renew-preview", setup, key, previous, staged,
                   self.architecture)
            info = file_digest(staged, 16384)
            exact_main()
            self.confirm()
            uploaded = request(UPLOAD + str(self.release["id"]) + "/assets?name=" + self.stage, "POST", asset=staged)
            verify_remote_asset(uploaded, self.stage, info)
            self.release = {**self.release, "assets": [*self.release["assets"], uploaded]}
            self.confirm()
            # Finish a verified swap under the serial lock even if main advances.
            self.recover()
            print("Renewed manifest:", self.release["tag_name"], self.channel, self.architecture)


def renew():
    if os.environ.get("AZAR_RELEASES_ENABLED") != "true":
        raise ValueError("Release publication is disabled")
    exact_main()
    require_release_repo()
    releases = reconciled_releases()
    tags = tag_versions()
    for release, numeric, channel in active_releases(releases, tags):
        for architecture in verified_manifests(release, numeric, tags, channel):
            exact_main()
            renewal = ManifestRenewal(release, numeric, channel, tags, architecture)
            renewal.renew()
            release = renewal.release


if __name__ == "__main__":
    try:
        renew()
    except StaleMain:
        print("Manifest renewal skipped: a newer main revision is present.")
    except (ValueError, OSError, KeyError, subprocess.CalledProcessError) as error:
        raise SystemExit(str(error))
