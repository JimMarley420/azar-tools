import unittest
from unittest.mock import patch
from release_plan import make_plan, collect_decisions, version, ROLLOUT_BASE
from policy import release_decision

SHA = "a" * 40
WINDOWS = ["azarSkip.UI/azarSkip.UI/GuestSessionWindow.xaml"]


def decision(number, rank, policy):
    return {"number": number, "rank": rank, "policy": policy}


class ReleasePlanTests(unittest.TestCase):
    def test_semver_and_path_aware_classification(self):
        def pr(title, labels, body=""):
            return {"number": 4, "title": title, "body": body, "labels": [{"name": x} for x in labels]}
        for title, rank in [("fix: button", 1), ("perf: faster", 1), ("feat: settings", 2),
                            ("refactor: layout", 1), ("feat!: protocol", 3)]:
            self.assertEqual(release_decision(pr(title, ["update: optional"]), WINDOWS), decision(4, rank, "optional"))
        self.assertEqual(release_decision(pr("feat: server", []), ["server/v2/server.cjs"]), decision(4, 0, None))
        self.assertEqual(release_decision(pr("fix: compatibility", ["update: required"], "BREAKING CHANGE: contract"), WINDOWS)["rank"], 3)
        self.assertEqual(release_decision(pr("fix: layout", ["update: optional"], "<!-- BREAKING CHANGE: hidden -->"), WINDOWS)["rank"], 1)
        with self.assertRaises(ValueError):
            release_decision(pr("fix: layout", []), WINDOWS)
        with self.assertRaises(ValueError):
            release_decision(pr("docs: readme", ["update: required"]), ["README.md"])

    def test_highest_policy_and_bump_are_independent(self):
        p = make_plan("2.3.4", "2.1.0", [decision(1, 2, "optional"), decision(2, 1, "required")], SHA)
        self.assertEqual((p["version"], p["policy"], p["minimum_supported_version"]), ("2.4.0", "required", "2.4.0"))
        p = make_plan("2.3.4", "2.1.0", [decision(1, 1, "recommended")], SHA)
        self.assertEqual((p["version"], p["minimum_supported_version"]), ("2.3.5", "2.1.0"))

    def test_major_and_reserved_versions(self):
        p = make_plan("2.3.4", "2.0.0", [decision(1, 3, "optional")], SHA)
        self.assertEqual(p["version"], "3.0.0")
        p = make_plan("2.3.4", "2.0.0", [decision(1, 1, "optional")], SHA, allocated="2.3.6")
        self.assertEqual(p["version"], "2.3.7")

    def test_no_release_and_explicit_initial_release(self):
        p = make_plan("2.0.0", "0.0.0", [decision(1, 0, None)], SHA)
        self.assertFalse(p["release"])
        self.assertEqual(p["version"], "2.0.0")
        p = make_plan("2.0.0", "0.0.0", [decision(1, 2, "required")], SHA, first=True)
        self.assertTrue(p["release"])
        self.assertEqual((p["version"], p["minimum_supported_version"]), ("2.0.0", "2.0.0"))

    def test_invalid_versions_and_policy_fail_closed(self):
        for value in ["1.0.0", "2.01.0", "2.65535.0", "v2.0.0", "2.0.0-preview.1", "2.0.0\n"]:
            with self.assertRaises(ValueError):
                version(value)
        for decisions in [[decision(1, 1, None)], [decision(1, 0, "required")], [decision(1, 1, "optional"), decision(1, 2, "required")]]:
            with self.assertRaises(ValueError):
                make_plan("2.0.0", "0.0.0", decisions, SHA)
        with self.assertRaises(ValueError):
            make_plan("2.0.0", "2.1.0", [], SHA)
        with self.assertRaises(ValueError):
            make_plan("2.0.65534", "0.0.0", [decision(1, 1, "optional")], SHA)

    @patch("release_plan.pages", return_value=[])
    @patch("release_plan.git", side_effect=[SHA, ROLLOUT_BASE])
    @patch("release_plan.subprocess.run")
    def test_direct_commit_cannot_plan(self, run, git, pages):
        with self.assertRaisesRegex(ValueError, "one merged main PR"):
            collect_decisions(ROLLOUT_BASE, SHA)

    def test_collect_exact_merged_pr_and_reject_changed_metadata(self):
        pr = {"number": 42, "state": "closed", "merged_at": "2026-11-28T00:00:00Z",
              "merge_commit_sha": SHA,
              "base": {"ref": "main", "repo": {"full_name": "JimMarley420/azar-tools"}},
              "title": "feat: improve settings", "body": "", "changed_files": 1,
              "labels": [{"name": "update: recommended"}]}
        files = [{"filename": WINDOWS[0]}]
        with patch("release_plan.git", side_effect=[SHA, ROLLOUT_BASE]), \
             patch("release_plan.subprocess.run"), \
             patch("release_plan.pages", side_effect=[[pr], files]), \
             patch("release_plan.github", side_effect=[pr, pr]):
            self.assertEqual(collect_decisions(ROLLOUT_BASE, SHA), [decision(42, 2, "recommended")])
        altered = {**pr, "labels": [{"name": "update: required"}]}
        with patch("release_plan.git", side_effect=[SHA, ROLLOUT_BASE]), \
             patch("release_plan.subprocess.run"), \
             patch("release_plan.pages", side_effect=[[pr], files]), \
             patch("release_plan.github", side_effect=[pr, altered]):
            with self.assertRaisesRegex(ValueError, "metadata changed"):
                collect_decisions(ROLLOUT_BASE, SHA)

    @patch("release_plan.git", side_effect=[SHA, "b" * 40])
    @patch("release_plan.subprocess.run")
    def test_baseline_must_be_on_first_parent_chain(self, run, git):
        with self.assertRaisesRegex(ValueError, "first-parent history"):
            collect_decisions(ROLLOUT_BASE, SHA)
