"""Validate current PR metadata for the exact checked-out commit."""
import argparse
import json
import os
import subprocess
from urllib.parse import urlencode
from urllib.request import Request, HTTPRedirectHandler, build_opener
from policy import validate_title, validate_update_label

REPO = "JimMarley420/azar-tools"
API = "https://api.github.com/repos/" + REPO


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def github(path):
    token = os.environ.get("PR_METADATA_TOKEN")
    headers = {
        "Accept": "application/vnd.github+json",
        "User-Agent": "AzarRemote-pr-validation",
        "X-GitHub-Api-Version": "2022-11-28",
    }
    # Public metadata does not require a credential. Private repositories
    # still require the read-only token; API errors must fail closed.
    if token:
        headers["Authorization"] = "Bearer " + token
    request = Request(API + path, headers=headers)
    with build_opener(NoRedirect).open(request, timeout=20) as response:
        return json.load(response)


def pages(path, params=None, limit=31):
    for page in range(1, limit + 1):
        query = urlencode({**(params or {}), "per_page": 100, "page": page})
        items = github(path + "?" + query)
        if not isinstance(items, list):
            raise ValueError("Unexpected GitHub list response")
        yield from items
        if len(items) < 100:
            return
    raise ValueError("GitHub pagination limit reached")


def matching_prs(sha, branch, pulls):
    return [pr for pr in pulls
            if pr["head"]["sha"] == sha and pr["head"]["ref"] == branch
            and pr["base"]["repo"]["full_name"] == REPO and pr["base"]["ref"] == "main"]


def changed_paths(files, expected_count):
    files = list(files)
    if len(files) != expected_count or expected_count >= 3000:
        raise ValueError("Incomplete PR file list")
    return [path for file in files for path in (file["filename"], file.get("previous_filename")) if path]


def check(mode):
    sha = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
    branch = os.environ.get("CIRCLE_BRANCH", "")
    if branch == "main":
        print("PR metadata checks are not applicable to main.")
        return
    matches = matching_prs(sha, branch, pages("/pulls", {"state": "open"}, 10))
    if len(matches) != 1:
        raise ValueError("Expected one open PR targeting main for this commit. Open the PR and rerun.")
    number = matches[0]["number"]
    pr = github(f"/pulls/{number}")
    if pr["state"] != "open" or not matching_prs(sha, branch, [pr]):
        raise ValueError("PR changed during validation")
    if mode == "title":
        validate_title(pr["title"])
    else:
        paths = changed_paths(pages(f"/pulls/{number}/files"), pr["changed_files"])
        validate_update_label([label["name"] for label in pr["labels"]], paths)
    current = github(f"/pulls/{number}")
    if any(current[key] != pr[key] for key in ("state", "head", "base", "title", "labels", "changed_files")):
        raise ValueError("PR metadata changed during validation; rerun")
    print(f"PR #{number}: {mode} passed")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("title", "update-label"))
    try:
        check(parser.parse_args().mode)
    except Exception as error:
        raise SystemExit(str(error))
