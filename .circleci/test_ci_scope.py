import unittest
from unittest.mock import patch
from ci_scope import ALL, APPLICATION, lanes, select, pr_scope
from check_pr import REPO


class ScopeTests(unittest.TestCase):
    def test_documentation_and_labeler(self):
        self.assertEqual(lanes(["README.md", "docs/governance.md", "tools/auto-labeler/worker.mjs",
                                ".github/labels.json", ".circleci/policy.py"]), set())

    def test_component_changes(self):
        self.assertEqual(lanes(["extension/session-client.js"]), {"extension", "server"})
        self.assertEqual(lanes(["tools/session-host.test.cjs"]), {"extension", "server"})
        self.assertEqual(lanes(["tools/package-extension.cjs"]), {"extension", "server"})
        self.assertEqual(lanes(["azarSkip.UI/azarSkip.UI/Core/GuestSessionClient.cs"]), {"windows", "server"})
        self.assertEqual(lanes(["Installer/smoke-v2.ps1"]), {"windows", "server"})
        self.assertEqual(lanes(["tests/GuestSession.Integration/Program.cs"]), {"windows", "server"})
        self.assertEqual(lanes(["server/v2/server.cjs"]), APPLICATION)
        self.assertEqual(lanes(["server/package-lock.json"]), APPLICATION)
        self.assertEqual(lanes(["extension/session-client.js", "Installer/v2-version.txt"]), APPLICATION)

    def test_website_and_shared_inputs(self):
        for path in ("website/index.html", "website/fr/index.html", ".circleci/check_website.py",
                     "docs/development.md", "server/v2/README.md"):
            self.assertEqual(lanes([path]), {"website"})
        self.assertEqual(lanes(["extension/icons/icon128.png"]), {"extension", "server", "website"})
        self.assertEqual(lanes(["server/package-lock.json", "website/index.html"]), ALL)

    def test_unknown_or_pipeline_changes_are_conservative(self):
        for path in (".circleci/config.yml", ".circleci/ci_scope.py", ".circleci/test_ci_scope.py",
                     ".gitattributes", "new-build-file.json", "docs/unrecognized.bin"):
            self.assertEqual(lanes([path]), ALL)

    def test_main_manual_and_missing_branch_always_run(self):
        with patch("ci_scope.pr_scope") as scope:
            self.assertEqual(select("sha", "main"), ALL)
            self.assertEqual(select("sha", ""), ALL)
            self.assertEqual(select("sha", "feature", True), ALL)
            scope.assert_not_called()

    def test_scope_failure_never_skips(self):
        with patch("ci_scope.pr_scope", side_effect=ValueError("incomplete")):
            self.assertEqual(select("sha", "feature"), ALL)

    def test_rename_uses_both_paths_and_rejects_changed_pr(self):
        pr = {"number": 4, "state": "open", "changed_files": 1,
              "head": {"sha": "sha", "ref": "feature"},
              "base": {"sha": "base", "repo": {"full_name": REPO}, "ref": "main"}}
        files = [{"filename": "docs/moved.md", "previous_filename": "extension/old.js"}]
        with patch("ci_scope.pages", side_effect=[[pr], files]), patch("ci_scope.github", side_effect=[pr, pr]):
            self.assertEqual(pr_scope("sha", "feature"), {"extension", "server"})
        with patch("ci_scope.pages", side_effect=[[pr], files]), patch("ci_scope.github", side_effect=[pr, {**pr, "changed_files": 2}]):
            self.assertEqual(select("sha", "feature"), ALL)
        with patch("ci_scope.pages", side_effect=[[pr], []]), patch("ci_scope.github", return_value=pr):
            self.assertEqual(select("sha", "feature"), ALL)
