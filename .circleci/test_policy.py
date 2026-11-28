import io
import os
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from policy import validate_title, validate_update_label
from check_pr import github, matching_prs, changed_paths, REPO, API


class PolicyTests(unittest.TestCase):
    def test_public_metadata_is_read_without_authorization_header(self):
        with patch.dict(os.environ, {}, clear=True), patch("check_pr.build_opener") as opener:
            opener.return_value.open.return_value.__enter__.return_value = io.BytesIO(b'{"number": 42}')
            self.assertEqual(github("/pulls/42"), {"number": 42})
            request = opener.return_value.open.call_args.args[0]
            self.assertEqual(request.full_url, API + "/pulls/42")
            self.assertIsNone(request.get_header("Authorization"))
            self.assertEqual(request.get_method(), "GET")

    def test_private_metadata_uses_configured_read_only_credential(self):
        with patch.dict(os.environ, {"PR_METADATA_TOKEN": "test-token"}, clear=True), \
             patch("check_pr.build_opener") as opener:
            opener.return_value.open.return_value.__enter__.return_value = io.BytesIO(b'{"number": 42}')
            self.assertEqual(github("/pulls/42"), {"number": 42})
            request = opener.return_value.open.call_args.args[0]
            self.assertEqual(request.get_header("Authorization"), "Bearer test-token")

    def test_metadata_errors_never_become_success_or_retry_with_different_auth(self):
        for code, token in ((404, ""), (403, ""), (429, ""), (401, "test-token")):
            with self.subTest(code=code, token=bool(token)), \
                 patch.dict(os.environ, {"PR_METADATA_TOKEN": token}, clear=True), \
                 patch("check_pr.build_opener") as opener:
                opener.return_value.open.side_effect = HTTPError(API + "/pulls/42", code, "denied", {}, None)
                with self.assertRaises(HTTPError) as failure:
                    github("/pulls/42")
                self.assertEqual(failure.exception.code, code)
                opener.return_value.open.assert_called_once()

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
