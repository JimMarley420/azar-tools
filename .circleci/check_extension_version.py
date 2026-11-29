"""Reject extension version reuse before merging or publishing."""
import json
import os
from pathlib import Path
import subprocess
import tempfile

from check_pr import pages
from extension_release import build_zip, same_version, version
from release_candidate import is_extension_release
from release_plan import git


def check_baseline(text, assets, baseline_text, baseline_assets):
    if version(text) < version(baseline_text):
        raise ValueError(f"Extension version {text} is older than main ({baseline_text}); update your branch.")
    if version(text) == version(baseline_text):
        if {name: info for name, (_, info) in assets.items()} != {
                name: info for name, (_, info) in baseline_assets.items()}:
            raise ValueError(f"Extension package changed without a version bump. Increase extension/manifest.json above {baseline_text}.")


def check_published(text, assets, releases):
    published = [item for item in releases if is_extension_release(item)
                 and not item["draft"] and not item["prerelease"]]
    if not published:
        raise ValueError("No published extension release found; cannot validate version.")
    newest = max(published, key=lambda item: version(item["tag_name"].removeprefix("extension-v")))
    latest = newest["tag_name"].removeprefix("extension-v")
    if version(text) < version(latest):
        raise ValueError(f"Extension version {text} is older than published version {latest}.")
    if version(text) == version(latest):
        try:
            same_version(newest, assets)
        except ValueError as error:
            raise ValueError(f"{error}. Increase extension/manifest.json above {latest}.") from error


def check_main(text, assets, root):
    # Fetch the current merge target, not the branch's possibly stale merge base.
    subprocess.run(["git", "fetch", "--no-tags", "--depth=1", "origin", "refs/heads/main"], check=True)
    main = git("rev-parse", "FETCH_HEAD")
    baseline = json.loads(git("show", main + ":extension/manifest.json"))["version"]
    if version(text) < version(baseline):
        raise ValueError(f"Extension version {text} is older than main ({baseline}); update your branch.")
    if version(text) > version(baseline):
        return
    source = root / "main-source"
    source.mkdir()
    archive = subprocess.check_output(["git", "archive", main, "extension", "tools",
                                       "LICENSE.txt", "PROJECT-NOTICE.txt"])
    subprocess.run(["tar", "-xf", "-", "-C", str(source)], input=archive, check=True)
    baseline_text, baseline_assets = build_zip(root, source=source)
    check_baseline(text, assets, baseline_text, baseline_assets)


def main():
    branch = os.environ.get("CIRCLE_BRANCH", "")
    if not branch:
        raise ValueError("Missing CircleCI branch")
    if git("rev-parse", "HEAD") != os.environ.get("CIRCLE_SHA1"):
        raise ValueError("Checkout does not match CircleCI pipeline revision")
    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory)
        candidate = root / "candidate"
        candidate.mkdir()
        text, assets = build_zip(candidate)
        check_published(text, assets, pages("/releases", limit=20))
        if branch != "main":
            check_main(text, assets, root)
    print(f"Extension version {text} validated against published releases and applicable main baseline.")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, KeyError, subprocess.CalledProcessError) as error:
        raise SystemExit(str(error))
