"""Build and publish the initial private prerelease; no stable publication."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
from urllib.parse import urlencode, urlsplit
from urllib.request import Request, build_opener

from check_pr import API, REPO, NoRedirect, github, pages
from release_plan import ROLLOUT_BASE, collect_decisions, git, make_plan

ROOT = Path("release-workspace")
TAG = "v2.0.0"
MAX_INSTALLER = 512 * 1024 * 1024
HEX = re.compile(r"[0-9a-f]{64}")
UUID = re.compile(r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}")
UPLOAD = "https://uploads.github.com/repos/" + REPO + "/releases/"


def exact_main():
    head = git("rev-parse", "HEAD")
    if os.environ.get("CIRCLE_BRANCH") != "main" or os.environ.get("CIRCLE_SHA1") != head:
        raise ValueError("Candidate requires a main pipeline for its checked-out commit")
    if github("/branches/main")["commit"]["sha"] != head:
        raise ValueError("Candidate is no longer current main")
    return head


def first_release_available():
    if list(pages("/releases", limit=2)):
        raise ValueError("Initial release only; an existing release requires the signed release ledger")
    if git("ls-remote", "--tags", "origin", "refs/tags/" + TAG):
        raise ValueError("Release tag already exists; never reuse a release version")


def current_plan():
    head = exact_main()
    if git("rev-parse", "--is-shallow-repository") == "true":
        subprocess.run(["git", "fetch", "--unshallow", "origin"], check=True)
    first_release_available()
    return make_plan("2.0.0", "0.0.0", collect_decisions(ROLLOUT_BASE, head), head, first=True)


def plan():
    data = current_plan()
    ROOT.mkdir(exist_ok=False)
    (ROOT / "release-plan.json").write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    subprocess.run(["node", "tools/package-extension.cjs"], check=True)
    ext = extension_version()
    shutil.make_archive(str(ROOT / ("AzarRemote-Chromium-" + ext)), "zip", "dist/extension-v2")


def extension_version():
    ext = json.loads(Path("extension/manifest.json").read_text())["version"]
    if not re.fullmatch(r"(0|[1-9][0-9]{0,4})(\.(0|[1-9][0-9]{0,4})){1,3}", ext) or any(int(x) > 65535 for x in ext.split(".")):
        raise ValueError("Invalid Chromium version")
    return ext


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


def validated_assets(root, data, ext, workflow, *, publish=False):
    if (data["version"] != "2.0.0" or data["tag"] != TAG or data["release"] is not True or
            data.get("channel") not in ("stable", "prerelease")):
        raise ValueError("Unexpected initial release plan")
    setup = root / "windows" / "AzarRemote-2.0.0-Setup.exe"
    receipt = read_json(root / "windows" / "candidate.json")
    info = file_digest(setup)
    if (receipt["commit"] != data["sha"] or receipt["version"] != data["version"] or
            receipt["workflow"] != workflow or not UUID.fullmatch(workflow or "") or
            not re.fullmatch(r"[1-9][0-9]*", str(receipt["job"])) or
            receipt["size"] != info["size"] or receipt["sha256"] != info["sha256"]):
        raise ValueError("Installer receipt does not match plan, workflow and bytes")
    checksum = setup.with_suffix(".exe.sha256")
    if checksum.read_text(encoding="ascii").splitlines() != [info["sha256"] + "  " + setup.name]:
        raise ValueError("Installer checksum mismatch")
    if publish:
        url = urlsplit(receipt.get("updateBaseUrl") or "")
        if (url.scheme != "https" or not url.hostname or url.username or url.password or
                url.query or url.fragment or not url.path.endswith("/") or
                not HEX.fullmatch(receipt.get("updateKeySha256") or "")):
            raise ValueError("Release publication requires configured update trust")
    files = [setup, checksum, root / "windows" / "candidate.json", root / "release-plan.json",
             root / ("AzarRemote-Chromium-" + ext + ".zip")]
    return {path.name: (path, file_digest(path)) for path in files}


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
        return json.load(response)


def verify_bundle(publish=False):
    data = read_json(ROOT / "release-plan.json")
    if data != current_plan():
        raise ValueError("Release plan changed; rebuild from current main")
    assets = validated_assets(ROOT, data, extension_version(), os.environ.get("CIRCLE_WORKFLOW_ID"), publish=publish)
    return data, assets


def verify_remote_asset(asset, name, info):
    if (asset.get("name") != name or asset.get("state") != "uploaded" or
            asset.get("size") != info["size"] or asset.get("digest") != "sha256:" + info["sha256"]):
        raise ValueError("Uploaded asset identity/digest mismatch: " + name)


def publish():
    data, assets = verify_bundle(publish=True)
    if data["channel"] != "prerelease":
        raise ValueError("Stable publication is not enabled; the merged PRs did not select prerelease")
    repo = request(API)
    if repo.get("full_name") != REPO or repo.get("private") is not True:
        raise ValueError("This workflow only permits private prereleases")
    # A publishing credential must also see drafts. Never resume/replace an
    # existing release automatically, even after an interrupted upload.
    if request(API + "/releases?per_page=1") != []:
        raise ValueError("A release or draft already exists; reconcile manually")
    exact_main()
    release = request(API + "/releases", "POST", {"tag_name": TAG, "target_commitish": data["sha"],
        "name": "Azar Remote 2.0.0", "body": "## Azar Remote 2.0.0\n\nRelease candidate for testing.\n\nSource: " + data["sha"],
        "draft": True, "prerelease": True, "make_latest": "false"})
    rid = release.get("id")
    if type(rid) is not int or rid <= 0 or release.get("draft") is not True or release.get("tag_name") != TAG:
        raise ValueError("Unexpected draft response; reconcile manually")
    for name, (path, info) in assets.items():
        uploaded = request(UPLOAD + str(rid) + "/assets?" + urlencode({"name": name}), "POST", asset=path)
        verify_remote_asset(uploaded, name, info)
    draft = request(API + "/releases/" + str(rid))
    if draft.get("draft") is not True or draft.get("prerelease") is not True or draft.get("tag_name") != TAG:
        raise ValueError("Draft changed during upload")
    remote = draft.get("assets") or []
    if len(remote) != len(assets) or {a["name"] for a in remote} != set(assets):
        raise ValueError("Unexpected draft asset set")
    for asset in remote:
        verify_remote_asset(asset, asset["name"], assets[asset["name"]][1])
    exact_main()
    # The published tag may be created by GitHub from target_commitish.
    # Do not publish a draft whose target changed.
    if draft.get("target_commitish") != data["sha"]:
        raise ValueError("Draft target changed")
    if git("ls-remote", "--tags", "origin", "refs/tags/" + TAG):
        raise ValueError("Tag appeared before publication; reconcile manually")
    if request(API).get("private") is not True:
        raise ValueError("Repository visibility changed during upload")
    result = request(API + "/releases/" + str(rid), "PATCH",
                     {"draft": False, "prerelease": True, "make_latest": "false"})
    if result.get("draft") is not False or result.get("prerelease") is not True or result.get("tag_name") != TAG:
        raise ValueError("Unexpected publication response; reconcile manually")
    print("Private prerelease published:", TAG)


if __name__ == "__main__":
    try:
        command = sys.argv[1:]
        if command == ["plan"]:
            plan()
        elif command == ["verify"]:
            verify_bundle()
            print("Candidate artifacts verified")
        elif command == ["publish"]:
            publish()
        else:
            raise ValueError("Expected plan, verify or publish")
    except (ValueError, OSError, KeyError, subprocess.CalledProcessError) as error:
        raise SystemExit(str(error))
