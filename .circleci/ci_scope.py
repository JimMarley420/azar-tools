"""Conservative PR validation scope. Uncertain scope always runs the full suite."""
import argparse
import os
import subprocess
import sys
from check_pr import github, pages, matching_prs, changed_paths

APPLICATION = frozenset({"extension", "server", "windows"})
ALL = APPLICATION | {"website"}
WEBSITE_INPUTS = {".circleci/check_website.py", "docs/development.md",
                  "server/v2/README.md", "extension/icons/icon128.png"}
DOCUMENTATION = {
    "README.md", "README.fr.md", "CONTRIBUTING.md", "SECURITY.md", "LICENSE.txt",
    "Installer/updates.md", "server/README.md", "server/v2/README.md",
    ".github/labels.json", ".github/pull_request_template.md",
}
GOVERNANCE = {".circleci/check_pr.py", ".circleci/policy.py", ".circleci/test_policy.py"}
RELEASE_TOOLS = {"tools/sign-preview.cjs", "tools/release-promotion.test.cjs"}


def lanes(paths):
    selected = set()
    for path in paths:
        if path.startswith("website/") or path in WEBSITE_INPUTS:
            selected.add("website")
        if path.startswith("website/") or path == ".circleci/check_website.py":
            continue
        if (path in DOCUMENTATION or path in GOVERNANCE or path in RELEASE_TOOLS
                or path.startswith((".github/ISSUE_TEMPLATE/", "tools/auto-labeler/"))
                or (path.startswith("docs/") and path.endswith(".md"))):
            continue
        if path.startswith(("extension/", "tools/session-")) or path in {
            "tools/check-extension.cjs", "tools/package-extension.cjs"
        }:
            selected.update(("extension", "server"))
        elif path.startswith(("azarSkip.UI/", "Installer/", "tests/GuestSession.Integration/")):
            selected.update(("windows", "server"))
        elif path.startswith("server/"):
            selected.update(APPLICATION)
        else:
            return ALL
    return frozenset(selected)


def pr_scope(sha, branch):
    matches = matching_prs(sha, branch, pages("/pulls", {"state": "open"}, 10))
    if len(matches) != 1:
        raise ValueError("Ambiguous or missing PR")
    number = matches[0]["number"]
    pr = github(f"/pulls/{number}")
    if pr["state"] != "open" or not matching_prs(sha, branch, [pr]):
        raise ValueError("PR changed")
    paths = changed_paths(pages(f"/pulls/{number}/files"), pr["changed_files"])
    current = github(f"/pulls/{number}")
    if any(current[key] != pr[key] for key in ("state", "head", "base", "changed_files")):
        raise ValueError("PR changed during scope selection")
    return lanes(paths)


def select(sha, branch, force=False):
    if force or not branch or branch == "main":
        return ALL
    try:
        return pr_scope(sha, branch)
    except Exception as error:
        print(f"Scope unavailable ({type(error).__name__}); running full validation.", file=sys.stderr)
        return ALL


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("lane", choices=sorted(ALL))
    parser.add_argument("--force", choices=("true", "false"), default="false")
    parser.add_argument("--installer", choices=("true", "false"), default="false")
    args = parser.parse_args()
    sha = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
    required = select(sha, os.environ.get("CIRCLE_BRANCH", ""),
                      args.force == "true" or args.installer == "true")
    print("run" if args.lane in required else "skip")
