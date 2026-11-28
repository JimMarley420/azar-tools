import unittest
from policy import validate_title, validate_update_label
from check_pr import matching_prs, changed_paths, REPO


class PolicyTests(unittest.TestCase):
    def test_titles(self):
        for title in ("feat: add session settings", "fix(windows): restore connection", "feat!: change protocol", "docs: update README"):
            validate_title(title)
        for title in ("Phase 08C", "Fix: uppercase", "fix: ", " fix: bad", "fix: a\nb"):
            with self.assertRaises(ValueError):
                validate_title(title)

    def test_windows_change_requires_exactly_one_manual_label(self):
        for path in ("azarSkip.UI/azarSkip.UI/Core/AuthenticatedUpdates.cs", "Installer/v2-version.txt", "Installer/build-v2.ps1", "azarSkip.UI/azarSkip.UI/azarSkip.UI.csproj", "LICENSE.txt", "PROJECT-NOTICE.txt", "azarSkip.UI/azarSkip.UI/licenses/WPF-UI.txt"):
            for label in ("update: optional", "update: recommended", "update: required"):
                validate_update_label([label, "type: bug"], [path])
                validate_update_label([label, "release: prerelease"], [path])
            for labels in ([], ["update: unknown"], ["update: required", "update: optional"]):
                with self.assertRaises(ValueError):
                    validate_update_label(labels, [path])

    def test_other_changes_do_not_trigger_windows_update(self):
        paths = ["server/v2/server.cjs", "extension/session-content.js", "docs/development.md", "README.fr.md", ".circleci/config.yml", "tests/GuestSession.Integration/Program.cs", "Installer/updates.md", "Installer/smoke-v2.ps1"]
        validate_update_label(["type: feature"], paths)
        validate_update_label(["release: prerelease"], paths)
        with self.assertRaises(ValueError):
            validate_update_label(["update: optional"], paths)
        with self.assertRaises(ValueError):
            validate_update_label([], paths + ["azarSkip.UI/azarSkip.UI/GuestSessionWindow.xaml"])

    def test_rename_and_truncated_listing(self):
        paths = changed_paths([{"filename": "docs/moved.md", "previous_filename": "azarSkip.UI/old.cs"}], 1)
        with self.assertRaises(ValueError):
            validate_update_label([], paths)
        with self.assertRaises(ValueError):
            changed_paths([], 1)

    def test_exact_pr_head_and_base(self):
        pr = {"head": {"sha": "a", "ref": "feature"}, "base": {"repo": {"full_name": REPO}, "ref": "main"}}
        self.assertEqual(matching_prs("a", "feature", [pr]), [pr])
        self.assertEqual(matching_prs("b", "feature", [pr]), [])
        self.assertEqual(matching_prs("a", "other", [pr]), [])
        self.assertEqual(matching_prs("a", "feature", [{**pr, "base": {**pr["base"], "ref": "dev"}}]), [])
