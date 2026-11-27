import re

TITLE = re.compile(r"(feat|fix|perf|docs|ci|test|refactor|chore|build|style|revert)(?:\([a-zA-Z0-9][a-zA-Z0-9._/-]*\))?(!)?: \S[^\r\n]*")
LEVELS = {"update: optional", "update: recommended", "update: required"}


def validate_title(title):
    if not isinstance(title, str) or title != title.strip() or not TITLE.fullmatch(title):
        raise ValueError("Use a Conventional Commit title, e.g. fix(windows): restore connection")


def affects_windows(paths):
    for path in paths:
        path = path.casefold()
        if path.endswith((".md", ".txt")) and path != "installer/v2-version.txt":
            continue
        if path.startswith(("azarskip.ui/", "installer/")):
            if path in {"installer/azarremote.iss", "installer/build.ps1", "installer/smoke-v2.ps1"}:
                continue
            return True
    return False


def validate_update_label(labels, paths):
    selected = [label for label in labels if label.casefold().startswith("update:")]
    if affects_windows(paths):
        if len(selected) != 1 or selected[0] not in LEVELS:
            raise ValueError("Windows changes require exactly one label: update: optional, update: recommended, or update: required")
    elif selected:
        raise ValueError("PRs without Windows artifact changes must not have update labels")
