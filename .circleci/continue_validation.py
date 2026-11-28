"""Select validation scope once and continue the same CircleCI pipeline."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
from urllib.request import Request, build_opener

from check_pr import NoRedirect
from ci_scope import ALL, select
from release_candidate import current_plan, NoRelease, HEX
from release_plan import version


def parameters(sha, branch, *, force=False, installer=False, candidate=False, publish=False,
               publish_release=False, promote_version="", approved_sha256="", automatic=False):
    if publish_release and (not candidate or publish):
        raise ValueError("publish-release requires release-candidate and excludes publish-prerelease")
    if promote_version or approved_sha256:
        version(promote_version)
        if branch != "main" or not HEX.fullmatch(approved_sha256) or installer or candidate or publish or publish_release:
            raise ValueError("Promotion requires main, a version and approved digest, without build flags")
    if automatic and branch == "main" and not (installer or candidate or promote_version):
        try:
            current_plan()
        except NoRelease:
            print("No new Windows release inputs", file=sys.stderr)
        else:
            candidate = publish_release = True
    if publish and not candidate:
        raise ValueError("publish-prerelease requires release-candidate")
    if candidate and branch != "main":
        raise ValueError("Release candidates require main")
    if installer and candidate:
        raise ValueError("Choose either build-installer or release-candidate")
    selected = select(sha, branch, force or installer or candidate)
    return {**{"scope-" + lane: lane in selected for lane in sorted(ALL)},
            "run-standalone-installer": installer,
            "run-candidate": candidate,
            "run-publisher": publish or publish_release,
            **({"preview-only": True} if publish else {}),
            **({"target-promotion-version": promote_version, "target-approved-sha256": approved_sha256} if promote_version else {})}


def continue_pipeline(values):
    key = os.environ.get("CIRCLE_CONTINUATION_KEY")
    if not key:
        raise ValueError("Missing CircleCI continuation key")
    config = Path(__file__).with_name("continue.yml").read_text(encoding="utf-8")
    body = json.dumps({"continuation-key": key, "configuration": config,
                       "parameters": values}).encode("utf-8")
    request = Request("https://circleci.com/api/v2/pipeline/continue",
                      data=body, headers={"Content-Type": "application/json"}, method="POST")
    # A continuation is single-use; do not retry an ambiguous POST.
    with build_opener(NoRedirect).open(request, timeout=30) as response:
        if response.status not in (200, 201, 202):
            raise ValueError("Unexpected continuation response")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for option in ("force", "installer", "candidate", "publish", "publish-release"):
        parser.add_argument("--" + option, choices=("true", "false"), default="false")
    args = parser.parse_args()
    head = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
    if os.environ.get("CIRCLE_SHA1") != head:
        raise ValueError("Checkout does not match CircleCI pipeline revision")
    values = parameters(head, os.environ.get("CIRCLE_BRANCH", ""),
                        **{name: value == "true" for name, value in vars(args).items()},
                        promote_version=os.environ.get("PROMOTE_VERSION", ""),
                        approved_sha256=os.environ.get("APPROVED_SHA256", ""),
                        automatic=os.environ.get("AZAR_RELEASES_ENABLED") == "true")
    print("Continuation parameters:", json.dumps(values, sort_keys=True), flush=True)
    continue_pipeline(values)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, subprocess.CalledProcessError) as error:
        raise SystemExit(str(error))
