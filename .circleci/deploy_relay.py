"""Advance Coolify's deployment branch to a validated main checkout."""
import os
from pathlib import Path
import subprocess
import tempfile

from release_candidate import StaleMain, exact_main
from check_pr import REPO

REF = "refs/heads/deploy/relay"
URL = "https://github.com/" + REPO + ".git"
INPUTS = ("server/v2", "server/package.json", "server/package-lock.json",
          "server/Dockerfile", "server/.dockerignore", "server/LICENSE.txt", "server/SOURCE-README.md")


def git(*args, env=None):
    return subprocess.check_output(["git", *args], text=True, env=env).strip()


def promote():
    if os.environ.get("AZAR_RELAY_DEPLOY_ENABLED") != "true":
        raise ValueError("Relay deployment is disabled")
    head = exact_main()
    if not os.environ.get("RELAY_DEPLOY_TOKEN"):
        raise ValueError("Missing relay deployment credential")
    # Override checkout credential helpers and SSH configuration. Never put
    # the token in a URL, command argument, git config or printed output.
    with tempfile.TemporaryDirectory() as directory:
        askpass = Path(directory) / "askpass"
        askpass.write_text('#!/bin/sh\ncase "$1" in *Username*) printf "%s\\n" x-access-token;; *Password*) printf "%s\\n" "$RELAY_DEPLOY_TOKEN";; *) exit 1;; esac\n')
        askpass.chmod(0o700)
        env = {**os.environ, "GIT_ASKPASS": str(askpass), "GIT_TERMINAL_PROMPT": "0"}
        def remote(*args):
            return git("-c", "credential.helper=", "-c", "http.extraHeader=", *args, env=env)
        current = remote("ls-remote", "--heads", URL, REF)
        if current:
            old, ref = current.split("\t")
            if ref != REF:
                raise ValueError("Unexpected deployment ref")
            if old == head:
                print("Relay already points to validated revision")
                return
            remote("fetch", "--no-tags", URL, REF)
            if git("rev-parse", "FETCH_HEAD") != old:
                raise ValueError("Deployment branch changed during planning")
            if git("rev-parse", "--is-shallow-repository") == "true":
                remote("fetch", "--unshallow", "--no-tags", URL, "main")
            subprocess.run(["git", "merge-base", "--is-ancestor", old, head], check=True)
            if not git("diff", "--name-only", old, head, "--", *INPUTS):
                print("No relay build inputs changed")
                return
        if exact_main() != head:
            raise ValueError("Main changed during deployment")
        # Normal push only: never overwrite or rewind another deployment.
        remote("push", URL, head + ":" + REF)
        if remote("ls-remote", "--heads", URL, REF) != head + "\t" + REF:
            raise ValueError("Deployment branch did not retain validated revision")
        print("Relay deployment revision:", head)


if __name__ == "__main__":
    try:
        promote()
    except StaleMain:
        print("Relay deployment skipped: a newer main revision is present.")
    except (ValueError, OSError, subprocess.CalledProcessError) as error:
        raise SystemExit(str(error))
