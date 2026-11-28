"""Publish generated website files to the dedicated GitHub Pages branch."""
import os
from pathlib import Path
import subprocess
import tempfile

from build_website import SOURCE, render
from check_pr import REPO, github, pages
from release_candidate import StaleMain, exact_main

URL = "https://github.com/" + REPO + ".git"
REF = "refs/heads/gh-pages"


def git(directory, *args, env=None):
    return subprocess.check_output(
        ["git", "-C", str(directory), "-c", "credential.helper=", "-c", "http.extraHeader=", *args],
        text=True, env=env).strip()


def require_public():
    repo = github("")
    if repo.get("full_name") != REPO or repo.get("private") is not False or repo.get("visibility") != "public":
        raise ValueError("Website deployment requires a public repository")


def publish_tree(output, remote, env, source_sha, verify):
    # The working tree contains only freshly rendered files, never a source checkout.
    if (output / ".git").exists() or any(p.is_symlink() or p.name == ".git" for p in output.rglob("*")):
        raise ValueError("Unexpected generated site content")
    git(output, "init", "--initial-branch=gh-pages", env=env)
    git(output, "config", "user.name", "JimMarley420", env=env)
    git(output, "config", "user.email", "186522763+JimMarley420@users.noreply.github.com", env=env)
    previous = git(output, "ls-remote", "--heads", remote, REF, env=env)
    if previous:
        old, ref = previous.split("\t")
        if ref != REF:
            raise ValueError("Unexpected website ref")
        git(output, "fetch", "--no-tags", "--depth=1", remote, REF, env=env)
        if git(output, "rev-parse", "FETCH_HEAD", env=env) != old:
            raise ValueError("Website branch changed during fetch")
        # Keep generated files; use the previous commit as the parent.
        git(output, "reset", "--mixed", old, env=env)
    git(output, "add", "--all", env=env)
    if not git(output, "status", "--porcelain", env=env):
        verify()
        print("Website already up to date")
        return
    git(output, "commit", "-m", "docs: publish website from " + source_sha[:12], env=env)
    verify()
    git(output, "push", remote, "HEAD:" + REF, env=env)
    head = git(output, "rev-parse", "HEAD", env=env)
    if git(output, "ls-remote", "--heads", remote, REF, env=env) != head + "\t" + REF:
        raise ValueError("Website deployment ref changed")
    print("Published website from", source_sha)


def deploy():
    if os.environ.get("AZAR_WEBSITE_DEPLOY_ENABLED") != "true":
        raise ValueError("Website deployment is disabled")
    head = exact_main()
    require_public()
    if not os.environ.get("GH_PAGES_TOKEN", "").strip():
        raise ValueError("Missing website deployment credential")
    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory)
        output = root / "site"
        render(SOURCE, output, list(pages("/releases", limit=20)))
        askpass = root / "askpass"
        askpass.write_text('#!/bin/sh\ncase "$1" in *Username*) printf "%s\\n" x-access-token;; *Password*) printf "%s\\n" "$GH_PAGES_TOKEN";; *) exit 1;; esac\n')
        askpass.chmod(0o700)
        env = {**os.environ, "GIT_ASKPASS": str(askpass), "GIT_TERMINAL_PROMPT": "0"}
        def verify():
            require_public()
            if exact_main() != head:
                raise ValueError("Main changed during website deployment")
        publish_tree(output, URL, env, head, verify)


if __name__ == "__main__":
    try:
        deploy()
    except StaleMain:
        print("Website deployment skipped: a newer main revision is present.")
    except (ValueError, OSError, subprocess.CalledProcessError) as error:
        raise SystemExit(str(error))
