import re

TITLE = re.compile(r"(feat|fix|perf|docs|ci|test|refactor|chore|build|style|revert)(?:\([a-zA-Z0-9][a-zA-Z0-9._/-]*\))?(!)?: \S[^\r\n]*")
LEVELS = {"update: optional", "update: recommended", "update: required"}


def validate_title(title):
    if not isinstance(title, str) or title != title.strip() or not TITLE.fullmatch(title):
        raise ValueError("Use a Conventional Commit title, e.g. fix(windows): restore connection")


def affects_windows(paths):
    for path in paths:
        path = path.casefold()
        if path in {"license.txt", "project-notice.txt"} or path.startswith("azarskip.ui/azarskip.ui/licenses/"):
            return True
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


def release_decision(pr, paths):
    """Use the same path and label policy for release planning and PR validation."""
    title = pr["title"]
    validate_title(title)
    labels = [label["name"] for label in pr["labels"]]
    validate_update_label(labels, paths)
    if not affects_windows(paths):
        return {"number": pr["number"], "rank": 0, "policy": None}
    kind, breaking = TITLE.fullmatch(title).groups()
    body = re.sub(r"<!--.*?(?:-->|\Z)", "", pr.get("body") or "", flags=re.S)
    rank = 3 if breaking or re.search(r"^BREAKING[ -]CHANGE: \S", body, re.M) else 2 if kind == "feat" else 1
    selected = next(label.split(": ", 1)[1] for label in labels if label in LEVELS)
    return {"number": pr["number"], "rank": rank, "policy": selected}
