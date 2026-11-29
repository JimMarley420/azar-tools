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
from release_candidate import current_plan, NoRelease, StaleMain, select_promotion, HEX
from release_plan import version


def parameters(sha, branch, *, force=False, installer=False, candidate=False, publish=False,
               publish_release=False, promote_prerelease=False, automatic=False, deploy_relay=False,
               renew_manifests=False, deploy_website=False):
    if renew_manifests:
        if branch != "main" or not automatic or any((force, installer, candidate, publish, publish_release, promote_prerelease)):
            raise ValueError("Manifest renewal requires enabled main publication without other trigger flags")
        return {"run-manifest-renewal": True}
    if publish_release and (not candidate or publish):
        raise ValueError("publish-release requires release-candidate and excludes publish-prerelease")
    extension_publish = automatic and branch == "main" and not (installer or candidate or promote_prerelease)
    promotion = {}
    if promote_prerelease:
        if branch != "main" or installer or candidate or publish or publish_release:
            raise ValueError("Promotion requires main without build or publication flags")
        target, commitment = select_promotion()
        version(target)
        if not HEX.fullmatch(commitment):
            raise ValueError("Invalid signed promotion digest commitment")
        promotion = {"target-promotion-version": target, "target-approval-commitment": commitment}
    if automatic and branch == "main" and not (installer or candidate or promote_prerelease):
        try:
            current_plan()
        except NoRelease:
            print("No new Windows release inputs", file=sys.stderr)
        except StaleMain:
            print("Automatic publication skipped: a newer main revision is present.", file=sys.stderr)
            extension_publish = deploy_relay = deploy_website = False
        else:
            candidate = publish_release = True
    if publish and not candidate:
        raise ValueError("publish-prerelease requires release-candidate")
    if candidate and branch != "main":
        raise ValueError("Release candidates require main")
    if installer and candidate:
        raise ValueError("Choose either build-installer or release-candidate")
    # An explicit Windows publication also needs a verified standalone extension.
    extension_publish = extension_publish or publish or publish_release
    selected = select(sha, branch, force or installer or candidate)
    return {**{"scope-" + lane: lane in selected for lane in sorted(ALL)},
            "run-standalone-installer": installer,
            "run-candidate": candidate,
            "run-publisher": publish or publish_release,
            **({"run-extension-publisher": True} if extension_publish else {}),
            **({"run-relay-deploy": True} if deploy_relay and branch == "main" and not (installer or promote_prerelease) else {}),
            **({"run-website-deploy": True} if deploy_website and branch == "main" and not installer and (not candidate or publish or publish_release) else {}),
            **({"preview-only": True} if publish else {}),
            **promotion}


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
    for option in ("force", "installer", "candidate", "publish", "publish-release", "promote-prerelease", "renew-manifests"):
        parser.add_argument("--" + option, choices=("true", "false"), default="false")
    args = parser.parse_args()
    head = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
    if os.environ.get("CIRCLE_SHA1") != head:
        raise ValueError("Checkout does not match CircleCI pipeline revision")
    values = parameters(head, os.environ.get("CIRCLE_BRANCH", ""),
                        **{name: value == "true" for name, value in vars(args).items()},
                        automatic=os.environ.get("AZAR_RELEASES_ENABLED") == "true",
                        deploy_relay=os.environ.get("AZAR_RELAY_DEPLOY_ENABLED") == "true",
                        deploy_website=os.environ.get("AZAR_WEBSITE_DEPLOY_ENABLED") == "true")
    print("Continuation parameters:", json.dumps(values, sort_keys=True), flush=True)
    continue_pipeline(values)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, subprocess.CalledProcessError) as error:
        raise SystemExit(str(error))
