"""Build versioned candidates and publish signed releases."""
import base64
import hashlib
import json
import os
from pathlib import Path
from contextlib import contextmanager
import re
import subprocess
import sys
import tempfile
import time
from urllib.parse import urlencode, urlsplit
from urllib.request import Request, build_opener
from urllib.error import HTTPError

from check_pr import API, REPO, NoRedirect, github, pages, changed_paths
from release_plan import ROLLOUT_BASE, collect_decisions, git, make_plan, version, format_version, exact_merged_pr
from policy import release_decision
from draft_receipt import complete_windows_assets, marked_body, recoverable_draft
from windows_distribution import (
    ARCHITECTURES, CHECKSUMS, COMPACT_LAYOUT_PATH, LEGACY, bundled_extension_names,
    checksum_text, compact_installer_assets, installer_assets, installer_name, manifest_assets, manifest_name,
)

ROOT = Path("release-workspace")
MAX_INSTALLER = 512 * 1024 * 1024
HEX = re.compile(r"[0-9a-f]{64}")
UUID = re.compile(r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}")
UPLOAD = "https://uploads.github.com/repos/" + REPO + "/releases/"


class NoRelease(ValueError):
    pass


class StaleMain(ValueError):
    pass


EXTENSION_TAG = re.compile(r"extension-v(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})")


def is_extension_release(release):
    tag = release.get("tag_name", "")
    match = EXTENSION_TAG.fullmatch(tag)
    return bool(match and any(map(int, match.groups())) and max(map(int, match.groups())) <= 65535)


def windows_releases(releases):
    return [release for release in releases if not is_extension_release(release)]


def exact_main():
    head = git("rev-parse", "HEAD")
    if os.environ.get("CIRCLE_BRANCH") != "main" or os.environ.get("CIRCLE_SHA1") != head:
        raise ValueError("Candidate requires a main pipeline for its checked-out commit")
    if github("/branches/main")["commit"]["sha"] != head:
        raise StaleMain("Candidate is no longer current main")
    return head


def tag_versions():
    tags = {}
    for line in git("ls-remote", "--tags", "--refs", "origin").splitlines():
        sha, ref = line.split("\t", 1)
        name = ref.removeprefix("refs/tags/")
        if not name.startswith("v") or not re.match(r"v[0-9]", name):
            continue
        numeric = version(name[1:])
        if numeric in tags or not re.fullmatch(r"[0-9a-f]{40}", sha):
            raise ValueError("Invalid or duplicate release tag")
        tags[numeric] = sha
    return tags


def manifest_asset(release, name):
    assets = [asset for asset in release["assets"] if asset["name"] == name]
    if len(assets) != 1 or assets[0]["state"] != "uploaded":
        raise ValueError("Missing or duplicate release asset: " + name)
    return assets[0]


def open_asset(asset, maximum):
    asset_id = asset["id"]
    if type(asset_id) is not int or asset_id <= 0 or not 0 < asset["size"] <= maximum:
        raise ValueError("Invalid ledger asset")
    token = os.environ.get("PR_METADATA_TOKEN")
    if not token:
        raise ValueError("Missing read-only ledger credential")
    opener = build_opener(NoRedirect)
    request = Request(API + "/releases/assets/" + str(asset_id),
                      headers={"Authorization": "Bearer " + token, "Accept": "application/octet-stream",
                               "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "AzarRemote-ledger"})
    try:
        response = opener.open(request, timeout=20)
    except HTTPError as error:
        url = error.headers.get("Location", "")
        target = urlsplit(url)
        if (error.code not in (302, 303, 307) or target.scheme != "https" or
                target.hostname not in ("release-assets.githubusercontent.com", "objects.githubusercontent.com") or
                target.username or target.password or target.port not in (None, 443)):
            raise
        # The GitHub credential is never forwarded to the download origin.
        response = opener.open(Request(url), timeout=20)
    return response


def download_manifest(asset):
    with open_asset(asset, 16384) as response:
        data = response.read(16385)
    if len(data) != asset["size"] or asset.get("digest") != "sha256:" + hashlib.sha256(data).hexdigest():
        raise ValueError("Ledger asset digest mismatch")
    return data


def ledger_manifest(release, channel, architecture=LEGACY):
    name = manifest_name(channel, architecture)
    # Renewal keeps a verified previous manifest until the replacement is visible.
    if not any(item["name"] == name for item in release["assets"]):
        name = manifest_name(channel, architecture, "-previous")
    return manifest_asset(release, name)


def verified_release(release, numeric, tags, channel, *, asset=None, architecture=LEGACY):
    manifest = download_manifest(asset if asset is not None else ledger_manifest(release, channel, architecture))
    with tempfile.TemporaryDirectory() as directory:
        file = Path(directory) / manifest_name(channel, architecture)
        file.write_bytes(manifest)
        signed = json.loads(subprocess.check_output(
            ["node", "tools/sign-preview.cjs", "verify-ledger", str(file), channel, architecture], text=True))
    if signed["version"] != format_version(numeric) or signed["source"] != tags[numeric]:
        raise ValueError("Signed manifest does not match its immutable release tag")
    installer = manifest_asset(release, installer_name(signed["version"], architecture))
    if installer["size"] != signed["size"] or installer.get("digest") != "sha256:" + signed["sha256"]:
        raise ValueError("Installer does not match signed ledger")
    return signed


def source_has_file(source, path):
    try:
        entry = github("/contents/" + path + "?" + urlencode({"ref": source}))
    except HTTPError as error:
        if error.code == 404:
            return False
        raise
    if entry.get("type") != "file" or entry.get("path") != path:
        raise ValueError("Unexpected release configuration in release source")
    return True


def source_has_architectures(source):
    return source_has_file(source, "Installer/architectures.json")


def source_has_compact_layout(source):
    return source_has_file(source, COMPACT_LAYOUT_PATH)


def release_architectures(release, source):
    names = {asset["name"] for asset in release["assets"]}
    legacy = set(installer_assets(release["tag_name"][1:], [LEGACY]))
    legacy |= {manifest_name(channel, LEGACY, state)
               for channel in ("stable", "preview") for state in ("", "-renewal", "-previous")}
    # The immutable source distinguishes a historical release from one stripped of all new assets.
    if not source_has_architectures(source):
        if any((name.startswith(("preview_", "stable_")) or "-Setup" in name) and name not in legacy for name in names):
            raise ValueError("Unexpected architecture assets on a historical release")
        return (LEGACY,)
    if len(names) != len(release["assets"]):
        raise ValueError("Duplicate asset names")
    if source_has_compact_layout(source):
        required = compact_installer_assets(release["tag_name"][1:], ARCHITECTURES)
    else:
        required = installer_assets(release["tag_name"][1:], ARCHITECTURES) | bundled_extension_names(names)
    manifest_names = {manifest_name(channel, arch, state) for channel in ("stable", "preview")
                      for arch in ARCHITECTURES for state in ("", "-renewal", "-previous")}
    if not required <= names or names - required - manifest_names:
        raise ValueError("Incomplete or unexpected Windows release assets")
    for arch in ARCHITECTURES:
        ledger_manifest(release, "preview", arch)
        if not release["prerelease"]:
            ledger_manifest(release, "stable", arch)
    return tuple(ARCHITECTURES)


def release_contract(signed):
    return {key: signed[key] for key in ("version", "source", "policy", "minimum_supported_version")}


def verified_manifests(release, numeric, tags, channel):
    architectures = release_architectures(release, tags[numeric])
    signed = {arch: verified_release(release, numeric, tags, channel, architecture=arch) for arch in architectures}
    contract = release_contract(signed[LEGACY])
    digests = {}
    for arch, item in signed.items():
        if release_contract(item) != contract:
            raise ValueError("Architecture manifests disagree on release policy or source")
        digests[installer_name(item["version"], arch)] = item["sha256"]
    if len(architectures) > 1:
        if any(asset["name"] == CHECKSUMS for asset in release["assets"]):
            checksum = manifest_asset(release, CHECKSUMS)
            if checksum["size"] > 1024 or download_manifest(checksum) != checksum_text(digests).encode("ascii"):
                raise ValueError("Installer checksums do not match signed ledger")
        else:
            for name, digest in digests.items():
                checksum = manifest_asset(release, name + ".sha256")
                if checksum["size"] > 1024 or download_manifest(checksum).decode("ascii").splitlines() != [
                        digest + "  " + name]:
                    raise ValueError("Installer checksum does not match signed ledger")
    return signed


def verified_stable(release, numeric, tags):
    return verified_manifests(release, numeric, tags, "stable")[LEGACY]


def plan_from_releases(head, releases, tags):
    indexed = {}
    for release in windows_releases(releases):
        if release["draft"]:
            if recoverable_draft(release):
                continue
            raise ValueError("Resolve existing release draft before allocating a new version")
        tag = release["tag_name"]
        if not tag.startswith("v"):
            raise ValueError("Unexpected release tag")
        numeric = version(tag[1:])
        if numeric not in tags or numeric in indexed:
            raise ValueError("Release tag missing or duplicated")
        indexed[numeric] = release
    if set(tags) != set(indexed):
        raise ValueError("Unaccounted release tag; reconcile before allocation")
    if not indexed:
        return make_plan("2.0.0", "0.0.0", collect_decisions(ROLLOUT_BASE, head), head, first=True)
    latest = max(indexed)
    stable_versions = [v for v, release in indexed.items() if not release["prerelease"]]
    if stable_versions:
        stable = max(stable_versions)
        signed = verified_stable(indexed[stable], stable, tags)
        base, previous, minimum = signed["source"], signed["version"], signed["minimum_supported_version"]
    else:
        stable = None
        base, previous, minimum = ROLLOUT_BASE, "2.0.0", "0.0.0"
    # Check for new Windows inputs since the last reserved version, not just
    # since stable. A documentation merge cannot allocate another candidate.
    new = collect_decisions(tags[latest], head)
    if not any(item["rank"] for item in new):
        raise NoRelease("No new Windows release changes since latest allocated version")
    decisions = collect_decisions(base, head)
    result = make_plan(previous, minimum, decisions, head, allocated=format_version(latest), new_decisions=new)
    if stable is None or latest > stable:
        result["channel"] = "prerelease"
    return result


def current_plan():
    head = exact_main()
    if git("rev-parse", "--is-shallow-repository") == "true":
        subprocess.run(["git", "fetch", "--unshallow", "origin"], check=True)
    return plan_from_releases(head, list(pages("/releases", limit=20)), tag_versions())


def plan():
    try:
        data = current_plan()
    except StaleMain:
        # Downstream jobs share this explicit no-candidate workspace receipt.
        data = {"sha": os.environ["CIRCLE_SHA1"], "superseded": True}
        print("Release planning skipped: a newer main revision is present.", file=sys.stderr)
    ROOT.mkdir(exist_ok=False)
    (ROOT / "release-plan.json").write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")


def read_json(path):
    if path.stat().st_size > 256 * 1024:
        raise ValueError("Candidate metadata too large")
    return json.loads(path.read_text(encoding="utf-8-sig"))


def file_digest(path, maximum=MAX_INSTALLER):
    if not path.is_file() or path.is_symlink() or not 0 < path.stat().st_size <= maximum:
        raise ValueError("Missing or oversized candidate asset: " + path.name)
    digest = hashlib.sha256()
    size = 0
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            size += len(chunk)
            if size > maximum:
                raise ValueError("Candidate asset exceeded size limit")
            digest.update(chunk)
    if size != path.stat().st_size:
        raise ValueError("Candidate asset changed during hashing")
    return {"size": size, "sha256": digest.hexdigest()}


def validated_assets(root, data, workflow, *, publish=False):
    version(data["version"])
    if (data["tag"] != "v" + data["version"] or data["release"] is not True or
            data.get("channel") not in ("stable", "prerelease") or
            not UUID.fullmatch(workflow or "")):
        raise ValueError("Unexpected release plan or workflow")
    windows = root / "windows"
    if not windows.is_dir() or windows.is_symlink() or {path.name for path in windows.iterdir()} != set(ARCHITECTURES):
        raise ValueError("Missing or unexpected architecture candidate directories")
    plan_path = root / "release-plan.json"
    plan_info = file_digest(plan_path, 256 * 1024)
    result = {plan_path.name: (plan_path, plan_info)}
    key = os.environ.get("V2UpdatePublicKey")
    fingerprint = hashlib.sha256(base64.b64decode(key, validate=True)).hexdigest() if key else None
    jobs = set()
    for arch, target in ARCHITECTURES.items():
        folder = windows / arch
        setup = folder / installer_name(data["version"], arch)
        checksum = folder / (setup.name + ".sha256")
        receipt_path = folder / "candidate.json"
        if folder.is_symlink() or not folder.is_dir() or {p.name for p in folder.iterdir()} != {
                setup.name, checksum.name, receipt_path.name}:
            raise ValueError("Missing or unexpected candidate files: " + arch)
        receipt_info = file_digest(receipt_path, 256 * 1024)
        receipt = read_json(receipt_path)
        info = file_digest(setup)
        smoke = {"native-startup", "incompatible-host-rejected"} if arch == "arm64" else {"native-startup"}
        if (receipt.get("architecture") != arch or receipt.get("installer") != setup.name or
                receipt.get("commit") != data["sha"] or receipt.get("version") != data["version"] or
                receipt.get("workflow") != workflow or receipt.get("planSha256") != plan_info["sha256"] or
                not re.fullmatch(r"[1-9][0-9]*", str(receipt.get("job"))) or
                receipt.get("size") != info["size"] or receipt.get("sha256") != info["sha256"] or
                receipt.get("peMachine") != target["machine"] or receipt.get("smoke") not in smoke):
            raise ValueError("Installer receipt does not match plan, workflow, validation and bytes: " + arch)
        checksum_info = file_digest(checksum, 1024)
        if checksum.read_text(encoding="ascii").splitlines() != [info["sha256"] + "  " + setup.name]:
            raise ValueError("Installer checksum mismatch: " + arch)
        if (receipt.get("updateRepository") != REPO or receipt.get("updateKeySha256") != fingerprint or
                (publish and fingerprint is None)):
            raise ValueError("Release candidate update trust mismatch: " + arch)
        jobs.add(str(receipt["job"]))
        result.update({setup.name: (setup, info), checksum.name: (checksum, checksum_info),
                       f"{arch}/candidate.json": (receipt_path, receipt_info)})
    if len(jobs) != 1:
        raise ValueError("Architecture receipts did not originate from the same Windows job")
    return result


def request(url, method="GET", payload=None, asset=None):
    token = os.environ.get("RELEASE_PUBLISH_TOKEN")
    if not token:
        raise ValueError("RELEASE_PUBLISH_TOKEN is required in the restricted publishing context")
    headers = {"Authorization": "Bearer " + token, "Accept": "application/vnd.github+json",
               "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "AzarRemote-release"}
    opener = build_opener(NoRedirect)
    if asset is not None:
        headers.update({"Content-Type": "application/octet-stream", "Content-Length": str(asset.stat().st_size)})
        with asset.open("rb") as stream, opener.open(Request(url, data=stream, headers=headers, method=method), timeout=300) as response:
            return json.load(response)
    if payload is not None:
        headers["Content-Type"] = "application/json"
    body = json.dumps(payload).encode() if payload is not None else None
    with opener.open(Request(url, data=body, headers=headers, method=method), timeout=30) as response:
        if method == "DELETE":
            if response.status != 204:
                raise ValueError("Unexpected deletion response")
            return None
        return json.load(response)


def verify_bundle(publish=False):
    expected = current_plan()
    data = read_json(ROOT / "release-plan.json")
    if data != expected:
        raise ValueError("Release plan changed; rebuild from current main")
    assets = validated_assets(ROOT, data, os.environ.get("CIRCLE_WORKFLOW_ID"), publish=publish)
    return data, assets


def verify_remote_asset(asset, name, info):
    if (asset.get("name") != name or asset.get("state") != "uploaded" or
            asset.get("size") != info["size"] or asset.get("digest") != "sha256:" + info["sha256"]):
        raise ValueError("Uploaded asset identity/digest mismatch: " + name)


def require_release_repo():
    repo = request(API)
    if repo.get("full_name") != REPO:
        raise ValueError("Release repository identity mismatch")
    if repo.get("private") is True and repo.get("visibility", "private") == "private":
        return
    if (repo.get("private") is False and repo.get("visibility") == "public"
            and os.environ.get("AZAR_PUBLIC_RELEASES_ENABLED") == "true"):
        return
    raise ValueError("This workflow only permits private releases unless public publication is explicitly enabled")


@contextmanager
def signing_key():
    encoded = os.environ.get("UPDATE_SIGNING_KEY_B64", "")
    if not encoded or not os.environ.get("V2UpdatePublicKey"):
        raise ValueError("Missing configured signing key or pinned public key")
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "signing.pem"
        key = base64.b64decode(encoded, validate=True)
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "wb") as stream:
            stream.write(key)
        signer("verify-key", path)
        yield path


def signer(*args):
    environment = {k: v for k, v in os.environ.items()
                   if k not in ("UPDATE_SIGNING_KEY_B64", "RELEASE_PUBLISH_TOKEN", "PR_METADATA_TOKEN")}
    subprocess.run(["node", "tools/sign-preview.cjs", *map(str, args)], env=environment, check=True)


def previous_stable(releases, directory):
    stable = [release for release in windows_releases(releases) if not release["draft"] and not release["prerelease"]]
    if not stable:
        return "--first-release"
    release = max(stable, key=lambda item: version(item["tag_name"][1:]))
    file = directory / "previous-stable.json"
    file.write_bytes(download_manifest(ledger_manifest(release, "stable")))
    return file


def signed_assets(data, assets, releases, directory, key):
    architectures = tuple(ARCHITECTURES)
    names = {installer_name(data["version"], arch) for arch in architectures}
    result = {name: assets[name] for name in names}
    checksums = directory / CHECKSUMS
    checksums.write_bytes(checksum_text({name: info["sha256"] for name, (_, info) in result.items()}).encode("ascii"))
    result[CHECKSUMS] = (checksums, file_digest(checksums, 1024))
    stable_route = data["channel"] == "stable"
    baseline = previous_stable(releases, directory) if stable_route else None
    for arch in architectures:
        setup, info = assets[installer_name(data["version"], arch)]
        preview = directory / manifest_name("preview", arch)
        signer("preview", setup, key, assets[f"{arch}/candidate.json"][0], assets["release-plan.json"][0], preview)
        result[preview.name] = (preview, file_digest(preview, 16384))
        if stable_route:
            stable = directory / manifest_name("stable", arch)
            signer("promote", setup, key, preview, info["sha256"], baseline, stable, arch)
            result[stable.name] = (stable, file_digest(stable, 16384))
    return result


def release_notes(data):
    """Build release notes from the same merged PRs used for version allocation."""
    lines = []
    seen = set()
    if data["version"] == "2.0.0":
        # The rollout baseline postdates the initial v2 application work.
        lines.extend([
            "## What's new",
            "",
            "- Redesigned Windows and Chromium session interfaces. (#6, #7, #29)",
            "- Isolated sessions, invitation-based access and secure reconnection. (#2, #3)",
            "- English and French interfaces, first-run guidance and saved preferences. (#8, #9)",
            "- Optional guest messages, local speech, Spotify requests, audio output and OBS integration. (#10–#16)",
            "- Signed installer downloads and update rollback protection. (#19, #33)",
            "",
        ])
    changes = []
    for decision in data["decisions"]:
        number = decision["number"]
        if not decision["rank"]:
            continue
        if number in seen or type(number) is not int or number <= 0:
            raise ValueError("Invalid release notes decision")
        seen.add(number)
        pull = github(f"/pulls/{number}")
        if pull["number"] != number or not exact_merged_pr(pull, pull.get("merge_commit_sha")):
            raise ValueError("Release notes require a merged main PR")
        paths = changed_paths(pages(f"/pulls/{number}/files"), pull["changed_files"])
        if release_decision(pull, paths) != {key: value for key, value in decision.items() if key != "prerelease"}:
            raise ValueError("PR release metadata changed while generating notes")
        title = pull["title"].split(": ", 1)[1]
        title = re.sub(r"[\x00-\x1f\x7f]", " ", title).strip()[:240]
        # Do not interpret contributor titles as arbitrary Markdown or HTML.
        title = re.sub(r"([\\\x60*_\[\]#<>!~|])", r"\\\1", title).replace("@", "＠")
        if not title:
            raise ValueError("Empty release note")
        changes.append(f"- {title[0].upper() + title[1:]} (#{number})")
    if changes:
        lines.extend(["## Changes", "", *changes, ""])
    notes = "\n".join(lines).strip()
    if not notes or len(notes.encode("utf-8")) > 48000 or len(changes) > 500:
        raise ValueError("Release notes are empty or exceed the supported size")
    return notes


def bundled_extension_assets(directory):
    # The independent extension publisher owns the version and canonical ZIP.
    # Import lazily because extension_release also uses the release ledger helpers.
    from extension_release import build_zip, ledger, remote_tags, same_version, version as extension_version

    tags = remote_tags()
    releases = [release for release in pages("/releases", limit=20) if is_extension_release(release)]
    indexed = ledger(releases, tags)
    text, assets = build_zip(directory)
    number = extension_version(text)
    if not indexed or number != max(indexed):
        raise ValueError("Publish the current extension version before the Windows release")
    same_version(indexed[number], assets)
    return assets


def publish(*, preview_only=False):
    data, assets = verify_bundle(publish=True)
    if preview_only and data["channel"] != "prerelease":
        raise ValueError("Prerelease-only publication cannot publish a stable route")
    require_release_repo()
    releases = reconcile_allocation(data)
    notes = release_notes(data)
    with tempfile.TemporaryDirectory() as directory, signing_key() as key:
        root = Path(directory)
        # Verify the separately published extension without duplicating its assets.
        bundled_extension_assets(root)
        assets = signed_assets(data, assets, releases, root, key)
        names = set(assets)
        if not complete_windows_assets(data["tag"], names, compact=True) or (
                manifest_assets("stable", ARCHITECTURES) <= names) != (data["channel"] == "stable"):
            raise ValueError("Incomplete or unexpected Windows publication asset set")
        upload_release(data, assets, notes)


def download_installer(asset, destination, expected):
    digest = hashlib.sha256()
    received = 0
    with open_asset(asset, MAX_INSTALLER) as response, destination.open("xb") as stream:
        while True:
            chunk = response.read(1024 * 1024)
            if not chunk:
                break
            received += len(chunk)
            if received > expected["size"]:
                raise ValueError("Installer exceeds signed size")
            digest.update(chunk)
            stream.write(chunk)
    if received != expected["size"] or digest.hexdigest() != expected["sha256"]:
        raise ValueError("Installer differs from approved signed bytes")


def promotion_target(releases, tags, numeric):
    releases = [release for release in windows_releases(releases) if not recoverable_draft(release)]
    if any(release["draft"] for release in releases):
        raise ValueError("Resolve existing drafts before promotion")
    indexed = {}
    for release in releases:
        number = version(release["tag_name"][1:])
        if number in indexed or release["tag_name"] != "v" + format_version(number):
            raise ValueError("Invalid release index")
        indexed[number] = release
    if not indexed or set(indexed) != set(tags) or numeric != max(indexed):
        raise ValueError("Only the newest allocated release can be promoted")
    release = indexed[numeric]
    if release["prerelease"] is not True:
        raise ValueError("Target is not a prerelease")
    return release


def select_promotion():
    """Resolve the signed candidate once, before the approval job is created."""
    exact_main()
    releases = list(pages("/releases", limit=20))
    tags = tag_versions()
    if not tags:
        raise ValueError("No prerelease to promote")
    numeric = max(tags)
    release = promotion_target(releases, tags, numeric)
    signed = verified_manifests(release, numeric, tags, "preview")
    return format_version(numeric), approval_digest(signed)


def approval_digest(manifests):
    if set(manifests) == {LEGACY}:
        return manifests[LEGACY]["sha256"]
    if set(manifests) != set(ARCHITECTURES):
        raise ValueError("Incomplete promotion digest set")
    identity = json.dumps({arch: item["sha256"] for arch, item in manifests.items()},
                          sort_keys=True, separators=(",", ":")).encode("ascii")
    return hashlib.sha256(b"AzarRemote installer approval v1\n" + identity).hexdigest()


def asset_identity(release):
    assets = [(asset["id"], asset["name"], asset["state"], asset["size"], asset.get("digest"))
              for asset in release["assets"]]
    if len({asset[1] for asset in assets}) != len(assets):
        raise ValueError("Duplicate asset names")
    return sorted(assets)


def release_identity(release):
    return (release["id"], release["tag_name"], release["draft"],
            release["prerelease"], release.get("target_commitish"), release.get("name"), release.get("body"),
            asset_identity(release))


def stage_promotion(release, numeric, tags, signed, releases, root, key):
    baseline = previous_stable(releases, root)
    assets = {}
    for arch, candidate in signed.items():
        setup = root / installer_name(candidate["version"], arch)
        download_installer(manifest_asset(release, setup.name), setup, candidate)
        preview = root / manifest_name("preview", arch)
        preview.write_bytes(download_manifest(ledger_manifest(release, "preview", arch)))
        stable = root / manifest_name("stable", arch)
        signer("promote-approved", setup, key, preview, candidate["sha256"], baseline, stable, arch)
        assets[stable.name] = (stable, file_digest(stable, 16384))
    return assets


def upload_promotion(original, numeric, tags, signed, staged):
    rid = original["id"]
    url = API + "/releases/" + str(rid)
    current = original
    expected = {asset["name"]: asset for asset in original["assets"]}
    stable_names = manifest_assets("stable", signed)
    for name in expected:
        if name.startswith(("stable.", "stable_", "stable-")) and name not in stable_names:
            raise ValueError("Unexpected stable manifest on prerelease")
    for arch, candidate in signed.items():
        name = manifest_name("stable", arch)
        previous = expected.get(name)
        if previous is not None:
            starter = previous["state"] == "starter" and previous["size"] == 0 and previous.get("digest") is None
            if not starter:
                signed_stable = verified_release(current, numeric, tags, "stable", architecture=arch)
                if (release_contract(signed_stable) != release_contract(candidate) or
                        any(signed_stable[field] != candidate[field] for field in ("size", "sha256"))):
                    raise ValueError("Interrupted promotion manifest differs from approved prerelease")
                if time.time() + 3600 < signed_stable["expires"] <= time.time() + 7 * 86400:
                    continue
            if release_identity(request(url)) != release_identity(current):
                raise ValueError("Prerelease changed during promotion")
            request(API + "/releases/assets/" + str(previous["id"]), "DELETE")
            del expected[name]
        if release_identity(request(url)) != release_identity({**current, "assets": list(expected.values())}):
            raise ValueError("Prerelease changed before stable metadata upload")
        path, info = staged[name]
        uploaded = request(UPLOAD + str(rid) + "/assets?" + urlencode({"name": name}), "POST", asset=path)
        verify_remote_asset(uploaded, name, info)
        expected[name] = uploaded
        current = {**current, "assets": list(expected.values())}
    if not stable_names <= set(expected) or release_identity(request(url)) != release_identity(current):
        raise ValueError("Release assets changed before promotion")
    return current


def promote_release(target, approved):
    numeric = version(target)
    if not HEX.fullmatch(approved):
        raise ValueError("Expected tester-approved installer commitment")
    head = exact_main()
    if git("rev-parse", "--is-shallow-repository") == "true":
        subprocess.run(["git", "fetch", "--unshallow", "origin"], check=True)
    require_release_repo()
    releases = reconciled_releases()
    tags = tag_versions()
    release = promotion_target(releases, tags, numeric)
    stable_releases = [item for item in releases if not item["prerelease"]]
    if stable_releases:
        latest_stable = max(stable_releases, key=lambda item: version(item["tag_name"][1:]))
        verified_stable(latest_stable, version(latest_stable["tag_name"][1:]), tags)
    signed = verified_manifests(release, numeric, tags, "preview")
    if approval_digest(signed) != approved:
        raise ValueError("Tester-approved installer commitment does not match prerelease")
    subprocess.run(["git", "merge-base", "--is-ancestor", signed[LEGACY]["source"], head], check=True)
    url = API + "/releases/" + str(release["id"])
    original = request(url)
    if release_identity(original) != release_identity(release):
        raise ValueError("Prerelease changed")
    with tempfile.TemporaryDirectory() as directory, signing_key() as key:
        staged = stage_promotion(original, numeric, tags, signed, releases, Path(directory), key)
        exact_main()
        require_release_repo()
        if (tag_versions() != tags or
                sorted(map(release_identity, reconciled_releases())) != sorted(map(release_identity, releases)) or
                release_identity(request(url)) != release_identity(original)):
            raise ValueError("Release changed before promotion")
        current = upload_promotion(original, numeric, tags, signed, staged)
        exact_main()
        require_release_repo()
        if tag_versions() != tags or release_identity(request(url)) != release_identity(current):
            raise ValueError("Release changed during promotion")
        result = request(url, "PATCH", {"prerelease": False, "make_latest": "true"})
        if (result.get("prerelease") is not False or result.get("draft") is not False or
                result.get("tag_name") != release["tag_name"] or asset_identity(result) != asset_identity(current)):
            raise ValueError("Unexpected promotion response; reconcile manually")
    print("Promoted approved prerelease:", target)


def reconciled_releases(*, new_tag=None, extension=False):
    def selected(items):
        return [item for item in items if is_extension_release(item) == extension]

    visible = [item for item in selected(pages("/releases", limit=20)) if not recoverable_draft(item)]
    # The write token also sees drafts hidden from read-only metadata tokens.
    write_visible = []
    interrupted = []
    for page in range(1, 21):
        items = request(API + "/releases?" + urlencode({"per_page": 100, "page": page}))
        if not isinstance(items, list):
            raise ValueError("Unexpected release list")
        scoped = selected(items)
        for item in scoped:
            if recoverable_draft(item):
                interrupted.append(item)
            elif item.get("draft") or item["tag_name"] == new_tag:
                raise ValueError("A release or draft already exists; reconcile manually")
            else:
                write_visible.append(item)
        if len(items) < 100:
            break
    else:
        raise ValueError("Release list limit reached")
    if sorted((item["id"], item["tag_name"], item["prerelease"]) for item in write_visible) != sorted(
            (item["id"], item["tag_name"], item["prerelease"]) for item in visible):
        raise ValueError("Release listing changed or credentials disagree")
    # Never mutate a paginated collection while enumerating it.
    for item in interrupted:
        exact_main()
        discard_stale_draft(item, {"tag": item["tag_name"], "sha": item["target_commitish"]})
    return visible


def reconcile_allocation(data):
    visible = reconciled_releases(new_tag=data["tag"])
    if data != plan_from_releases(exact_main(), visible, tag_versions()):
        raise ValueError("Release allocation changed")
    return visible


def discard_stale_draft(draft, data):
    # Only roll back a verified, unchanged CI draft with no allocated tag.
    rid = draft["id"]
    url = API + "/releases/" + str(rid)
    require_release_repo()
    current = request(url)
    if (current.get("id") != rid or current.get("draft") is not True or
            current.get("prerelease") is not True or current.get("tag_name") != data["tag"] or
            current.get("target_commitish") != data["sha"] or
            current.get("name") != draft.get("name") or current.get("body") != draft.get("body") or
            asset_identity(current) != asset_identity(draft)):
        raise ValueError("Stale draft changed; reconcile manually")
    if git("ls-remote", "--tags", "origin", "refs/tags/" + data["tag"]):
        raise ValueError("Stale draft already has a tag; reconcile manually")
    request(url, "DELETE")
    print("Discarded interrupted unpublished draft:", data["tag"], file=sys.stderr)


def upload_release(data, assets, notes, *, extension=False):
    if exact_main() != data["sha"]:
        raise ValueError("Release candidate does not match main")
    tag = data["tag"]
    preview = data["channel"] == "prerelease"
    release_name = ("Azar Remote Extension " if extension else "Azar Remote ") + data["version"]
    with signing_key() as key:
        body = marked_body(REPO, data, release_name, notes, assets, key)
    release = request(API + "/releases", "POST", {"tag_name": tag, "target_commitish": data["sha"],
        "name": release_name, "body": body,
        "draft": True, "prerelease": True, "make_latest": "false"})
    rid = release.get("id")
    if type(rid) is not int or rid <= 0 or release.get("draft") is not True or release.get("tag_name") != tag:
        raise ValueError("Unexpected draft response; reconcile manually")
    for name, (path, info) in assets.items():
        uploaded = request(UPLOAD + str(rid) + "/assets?" + urlencode({"name": name}), "POST", asset=path)
        verify_remote_asset(uploaded, name, info)
    draft = request(API + "/releases/" + str(rid))
    if (draft.get("draft") is not True or draft.get("prerelease") is not True or draft.get("tag_name") != tag or
            draft.get("body") != body or draft.get("name") != release_name):
        raise ValueError("Draft changed during upload")
    remote = draft.get("assets") or []
    if len(remote) != len(assets) or {a["name"] for a in remote} != set(assets):
        raise ValueError("Unexpected draft asset set")
    for asset in remote:
        verify_remote_asset(asset, asset["name"], assets[asset["name"]][1])
    # The published tag may be created by GitHub from target_commitish.
    # Do not publish a draft whose target changed.
    if draft.get("id") != rid or draft.get("target_commitish") != data["sha"]:
        raise ValueError("Draft target changed")
    if git("ls-remote", "--tags", "origin", "refs/tags/" + tag):
        raise ValueError("Tag appeared before publication; reconcile manually")
    require_release_repo()
    try:
        exact_main()
    except StaleMain:
        discard_stale_draft(draft, data)
        raise
    result = request(API + "/releases/" + str(rid), "PATCH",
                     {"draft": False, "prerelease": preview, "make_latest": "false" if preview or extension else "true", "body": notes})
    if result.get("draft") is not False or result.get("prerelease") is not preview or result.get("tag_name") != tag:
        raise ValueError("Unexpected publication response; reconcile manually")
    print("Release published:", tag, data["channel"])


def run_command(command):
    try:
        if command == ["plan"]:
            plan()
        elif command == ["verify"]:
            verify_bundle()
            print("Candidate artifacts verified")
        elif command == ["publish"]:
            publish()
        elif command == ["publish-prerelease"]:
            publish(preview_only=True)
        elif command == ["promote"]:
            promote_release(os.environ.get("PROMOTE_VERSION", ""), os.environ.get("PROMOTION_COMMITMENT", ""))
        else:
            raise ValueError("Expected plan, verify, publish, publish-prerelease or promote")
    except StaleMain:
        # Promotion is an explicit approval of a frozen artifact; never report
        # that it succeeded when its approval conditions could not be checked.
        if command not in (["verify"], ["publish"], ["publish-prerelease"]):
            raise
        print("Release " + command[0] + " skipped: a newer main revision is present.", file=sys.stderr)


if __name__ == "__main__":
    try:
        run_command(sys.argv[1:])
    except (ValueError, OSError, KeyError, subprocess.CalledProcessError) as error:
        raise SystemExit(str(error))
