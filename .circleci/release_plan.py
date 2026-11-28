"""Read-only Windows release planning from exact merged main PRs."""
import argparse
import json
import re
import subprocess

from check_pr import github, pages, changed_paths, REPO
from policy import release_decision

ROLLOUT_BASE = "089f767051f9edc7b1f728ebc858c5c7899e4c7d"
SHA = re.compile(r"[0-9a-f]{40}")
VERSION = re.compile(r"(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})")
LEVELS = ("optional", "recommended", "required")


def version(value, *, floor=False):
    if not isinstance(value, str) or not VERSION.fullmatch(value):
        raise ValueError("Expected a canonical numeric version")
    result = tuple(map(int, value.split(".")))
    if max(result) > 65534 or (result[0] < 2 and not (floor and result == (0, 0, 0))):
        raise ValueError("Version outside supported Windows range")
    return result


def format_version(parts):
    return ".".join(map(str, parts))


def make_plan(previous, minimum, decisions, sha, *, first=False, allocated=None):
    if not SHA.fullmatch(sha):
        raise ValueError("Invalid source revision")
    old = version(previous)
    low = version(minimum, floor=True)
    reserved = version(allocated or previous)
    if low > old or reserved < old:
        raise ValueError("Invalid version baseline")
    if first and (old != (2, 0, 0) or low != (0, 0, 0) or reserved != old):
        raise ValueError("Invalid first release baseline")
    numbers = set()
    for item in decisions:
        if (type(item["number"]) is not int or item["number"] <= 0 or item["number"] in numbers or
            type(item["rank"]) is not int or item["rank"] not in range(4) or
            (item["policy"] not in LEVELS if item["rank"] else item["policy"] is not None)):
            raise ValueError("Invalid or duplicate PR decision")
        numbers.add(item["number"])
    rank = max((item["rank"] for item in decisions), default=0)
    levels = [item["policy"] for item in decisions if item["rank"]]
    selected = max(levels, key=LEVELS.index, default="optional")
    major, minor, patch = reserved
    target = reserved if not rank else {
        1: (major, minor, patch + 1), 2: (major, minor + 1, 0), 3: (major + 1, 0, 0)
    }[rank]
    if first:
        target = old
    target_text = format_version(target)
    version(target_text)
    return {"schema": 1, "sha": sha, "previous": previous, "allocated": format_version(reserved),
            "version": target_text, "tag": "v" + target_text, "release": first or bool(rank),
            "policy": selected, "minimum_supported_version": format_version(target if selected == "required" else low),
            "decisions": decisions}


def git(*args):
    return subprocess.check_output(["git", *args], text=True).strip()


def exact_merged_pr(pr, sha):
    return (pr.get("merged_at") and pr.get("state") == "closed" and pr.get("merge_commit_sha") == sha
            and pr["base"]["ref"] == "main" and pr["base"]["repo"]["full_name"] == REPO)


def collect_decisions(base, head):
    if not SHA.fullmatch(base) or not SHA.fullmatch(head):
        raise ValueError("Expected full commit SHAs")
    if base == head:
        return []
    subprocess.run(["git", "merge-base", "--is-ancestor", base, head], check=True)
    commits = git("rev-list", "--first-parent", "--reverse", "--max-count=501", f"{base}..{head}").splitlines()
    if not commits or len(commits) > 500 or git("rev-parse", commits[0] + "^1") != base:
        raise ValueError("Release baseline is not on the bounded first-parent history")
    decisions = []
    for sha in commits:
        matches = [pr for pr in pages(f"/commits/{sha}/pulls", limit=5) if exact_merged_pr(pr, sha)]
        if len(matches) != 1:
            raise ValueError(f"Expected one merged main PR for {sha}")
        number = matches[0]["number"]
        pr = github(f"/pulls/{number}")
        if pr["number"] != number or not exact_merged_pr(pr, sha):
            raise ValueError("Merged PR identity changed")
        paths = changed_paths(pages(f"/pulls/{number}/files"), pr["changed_files"])
        decision = release_decision(pr, paths)
        current = github(f"/pulls/{number}")
        if (not exact_merged_pr(current, sha) or current["number"] != number or
                current["changed_files"] != pr["changed_files"] or release_decision(current, paths) != decision or
                current["title"] != pr["title"] or current.get("body") != pr.get("body")):
            raise ValueError("PR metadata changed during planning")
        decisions.append(decision)
    return decisions


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--first-release", action="store_true")
    parser.add_argument("--base")
    parser.add_argument("--previous-version")
    parser.add_argument("--minimum-supported-version")
    parser.add_argument("--allocated-version")
    args = parser.parse_args()
    origin = git("remote", "get-url", "origin")
    if origin not in (f"https://github.com/{REPO}.git", f"https://github.com/{REPO}",
                      f"git@github.com:{REPO}.git", f"ssh://git@github.com/{REPO}.git"):
        raise ValueError("Unexpected release repository origin")
    head = git("rev-parse", "HEAD")
    # The caller must fetch the protected upstream main ref. Never plan from a feature branch.
    if head != git("rev-parse", "refs/remotes/origin/main"):
        raise ValueError("Release planning requires the exact upstream main checkout")
    if args.first_release:
        if any((args.base, args.previous_version, args.minimum_supported_version, args.allocated_version)):
            raise ValueError("First release cannot override its baseline")
        base, previous, minimum = ROLLOUT_BASE, "2.0.0", "0.0.0"
    else:
        if not all((args.base, args.previous_version, args.minimum_supported_version)):
            raise ValueError("Supply the verified stable ledger baseline and version")
        base, previous, minimum = args.base, args.previous_version, args.minimum_supported_version
    decisions = collect_decisions(base, head)
    print(json.dumps(make_plan(previous, minimum, decisions, head, first=args.first_release,
                               allocated=args.allocated_version), indent=2))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, subprocess.CalledProcessError) as error:
        raise SystemExit(str(error))
