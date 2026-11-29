"""Publish the independently versioned browser extension ZIP."""
import base64
import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import zipfile

from check_pr import github, pages
from policy import validate_title
from release_candidate import (EXTENSION_TAG, StaleMain, exact_main, file_digest, git, manifest_asset,
                               open_asset, reconciled_releases, require_release_repo,
                               release_identity, upload_release, verify_remote_asset, windows_releases)
from release_plan import exact_merged_pr

MAX_ZIP = 16 * 1024 * 1024
PREFIX = "extension-v"
ASSET_PREFIX = "AzarRemote-Extension-"
EXTENSION_ID = "bkohdheeooefhmnfchndkfojinokmhjc"


def version(text):
    match = EXTENSION_TAG.fullmatch(PREFIX + text) if isinstance(text, str) else None
    if not match:
        raise ValueError("Expected a three-component browser extension version")
    numeric = tuple(map(int, match.groups()))
    if max(numeric) > 65535 or not any(numeric):
        raise ValueError("Invalid browser extension version")
    return numeric


def read_manifest(path):
    manifest = json.loads(path.read_text(encoding="utf-8"))
    raw_key = base64.b64decode(manifest["key"], validate=True)
    digest = hashlib.sha256(raw_key).hexdigest()[:32]
    extension_id = digest.translate(str.maketrans("0123456789abcdef", "abcdefghijklmnop"))
    if manifest["manifest_version"] != 3 or extension_id != EXTENSION_ID:
        raise ValueError("Unexpected distributed extension identity")
    version(manifest["version"])
    return manifest


def build_zip(root, *, source=Path('.')):
    package = root / "package"
    env = {key: value for key, value in os.environ.items()
           if key not in ("RELEASE_PUBLISH_TOKEN", "PR_METADATA_TOKEN", "UPDATE_SIGNING_KEY_B64")}
    subprocess.run(["node", "-e",
                    "require('./tools/package-extension.cjs').packageExtension(process.argv[1])",
                    str(package.resolve())], cwd=source, env=env, check=True)
    manifest = read_manifest(package / "manifest.json")
    if manifest != read_manifest(source / "extension/manifest.json"):
        raise ValueError("Packaged manifest differs from source")
    name = ASSET_PREFIX + manifest["version"] + ".zip"
    path = root / name
    files = sorted(p for p in package.rglob("*") if p.is_file())
    if not files or any(p.is_symlink() for p in files) or sum(p.stat().st_size for p in files) > MAX_ZIP:
        raise ValueError("Unexpected extension package contents or size")
    # Fixed ZIP metadata and no compressor-version variance: identical inputs produce identical bytes.
    with zipfile.ZipFile(path, "x") as archive:
        for file in files:
            entry = zipfile.ZipInfo(file.relative_to(package).as_posix(), (1980, 1, 1, 0, 0, 0))
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            archive.writestr(entry, file.read_bytes())
    info = file_digest(path, MAX_ZIP)
    checksum = root / (name + ".sha256")
    checksum.write_text(info["sha256"] + "  " + name + "\n", encoding="ascii")
    return manifest["version"], {name: (path, info), checksum.name: (checksum, file_digest(checksum, 1024))}


def remote_tags():
    result = {}
    for line in git("ls-remote", "--tags", "--refs", "origin", "refs/tags/extension-v*").splitlines():
        sha, ref = line.split("\t", 1)
        tag = ref.removeprefix("refs/tags/")
        number = version(tag.removeprefix(PREFIX))
        if number in result or not re.fullmatch(r"[0-9a-f]{40}", sha):
            raise ValueError("Invalid or duplicate extension tag")
        result[number] = sha
    return result


def ledger(releases, tags):
    indexed = {}
    for release in releases:
        number = version(release["tag_name"].removeprefix(PREFIX))
        if release["draft"] or release["prerelease"] or number in indexed or number not in tags:
            raise ValueError("Invalid extension release ledger")
        name = ASSET_PREFIX + release["tag_name"].removeprefix(PREFIX) + ".zip"
        if sorted(a["name"] for a in release["assets"]) != sorted([name, name + ".sha256"]):
            raise ValueError("Unexpected extension release assets")
        for asset_name, limit in ((name, MAX_ZIP), (name + ".sha256", 1024)):
            asset = manifest_asset(release, asset_name)
            if not 0 < asset["size"] <= limit or not re.fullmatch(r"sha256:[0-9a-f]{64}", asset.get("digest") or ""):
                raise ValueError("Invalid extension asset digest or size")
        indexed[number] = release
    if set(indexed) != set(tags):
        raise ValueError("Unaccounted extension tag")
    return indexed


def same_version(release, assets):
    for name, (_, info) in assets.items():
        try:
            verify_remote_asset(manifest_asset(release, name), name, info)
        except ValueError as error:
            raise ValueError("Extension version reused with different asset bytes: " + name) from error


def historical_package(releases):
    candidates = []
    for release in windows_releases(releases):
        if release["draft"] or release["prerelease"]:
            continue
        for asset in release.get("assets", []):
            name = asset["name"]
            match = re.fullmatch(r"AzarRemote-Chromium-([0-9]+\.[0-9]+\.[0-9]+)\.zip", name)
            if match:
                candidates.append((version(match[1]), release, asset))
    return max(candidates, key=lambda item: item[0], default=None)


def zip_contents(data):
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        entries = [entry for entry in archive.infolist() if not entry.is_dir()]
        if (len(entries) > 256 or len({entry.filename for entry in entries}) != len(entries) or
                sum(entry.file_size for entry in entries) > MAX_ZIP):
            raise ValueError("Invalid historical extension ZIP")
        return {entry.filename: archive.read(entry) for entry in entries}


def verify_migration(asset, new_path):
    with open_asset(asset, MAX_ZIP) as response:
        data = response.read(MAX_ZIP + 1)
    if (len(data) != asset["size"] or len(data) > MAX_ZIP or
            asset.get("digest") != "sha256:" + hashlib.sha256(data).hexdigest()):
        raise ValueError("Historical extension archive digest mismatch")
    if zip_contents(data) != zip_contents(new_path.read_bytes()):
        raise ValueError("Extension files changed without increasing their version")


def release_notes(previous, head):
    if previous is None:
        return "## Browser extension\n\nStandalone ZIP distribution for the Azar Remote host."
    subprocess.run(["git", "merge-base", "--is-ancestor", previous, head], check=True)
    commits = git("rev-list", "--first-parent", "--reverse", "--max-count=501",
                  previous + ".." + head).splitlines()
    if len(commits) > 500 or (commits and git("rev-parse", commits[0] + "^1") != previous):
        raise ValueError("Extension release history is incomplete")
    changes = []
    for sha in commits:
        if not git("diff", "--name-only", sha + "^1", sha, "--", "extension/", "tools/package-extension.cjs", "LICENSE.txt", "PROJECT-NOTICE.txt"):
            continue
        matches = [pr for pr in pages("/commits/" + sha + "/pulls", limit=5) if exact_merged_pr(pr, sha)]
        if len(matches) != 1:
            raise ValueError("Expected one merged extension PR for " + sha)
        pr = github("/pulls/" + str(matches[0]["number"]))
        if not exact_merged_pr(pr, sha):
            raise ValueError("Extension PR identity changed")
        validate_title(pr["title"])
        title = pr["title"].split(": ", 1)[1][:240]
        title = re.sub(r"([\\\x60*_\[\]#<>!~|])", r"\\\1", title).replace("@", "＠")
        changes.append(f"- {title[0].upper() + title[1:]} (#{pr['number']})")
    notes = "## Changes\n\n" + "\n".join(changes)
    if not changes or len(notes.encode("utf-8")) > 48000:
        raise ValueError("No supported extension release notes")
    return notes


def publish(*, for_windows=False):
    if not for_windows and os.environ.get("AZAR_RELEASES_ENABLED") != "true":
        raise ValueError("Automatic release publication is disabled")
    head = exact_main()
    require_release_repo()
    if git("rev-parse", "--is-shallow-repository") == "true":
        subprocess.run(["git", "fetch", "--unshallow", "origin"], check=True)
    tags = remote_tags()
    releases = reconciled_releases(extension=True)
    indexed = ledger(releases, tags)
    with tempfile.TemporaryDirectory() as directory:
        text, assets = build_zip(Path(directory))
        number = version(text)
        if indexed:
            newest = max(indexed)
            if number < newest:
                raise ValueError("Extension version rollback")
            if number == newest:
                same_version(indexed[newest], assets)
                print("Extension already published:", text)
                return
            previous = tags[newest]
        else:
            previous = None
            historical = historical_package(pages("/releases", limit=20))
            if historical:
                old, release, asset = historical
                if number < old:
                    raise ValueError("Extension version older than bundled release")
                if number == old:
                    verify_migration(asset, assets[ASSET_PREFIX + text + ".zip"][0])
                previous = git("ls-remote", "--tags", "--refs", "origin",
                               "refs/tags/" + release["tag_name"]).split("\t", 1)[0]
                if not re.fullmatch(r"[0-9a-f]{40}", previous):
                    raise ValueError("Historical release tag missing")
                if number == old:
                    previous = None
        # A migration of unchanged bytes still needs a standalone release.
        notes = release_notes(previous, head)
        if exact_main() != head or remote_tags() != tags:
            raise ValueError("Extension allocation changed")
        current = reconciled_releases(new_tag=PREFIX + text, extension=True)
        current_index = ledger(current, tags)
        if sorted(map(release_identity, current_index.values())) != sorted(map(release_identity, indexed.values())):
            raise ValueError("Extension release ledger changed")
        upload_release({"version": text, "tag": PREFIX + text, "sha": head, "channel": "stable"},
                       assets, notes, extension=True)


if __name__ == "__main__":
    try:
        if sys.argv[1:] not in ([], ["--for-windows"]):
            raise ValueError("Expected no arguments or --for-windows")
        publish(for_windows=sys.argv[1:] == ["--for-windows"])
    except StaleMain:
        print("Extension publication skipped: a newer main revision is present.")
    except (ValueError, OSError, KeyError, subprocess.CalledProcessError, zipfile.BadZipFile) as error:
        raise SystemExit(str(error))
