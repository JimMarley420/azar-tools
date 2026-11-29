import unittest
import re
from pathlib import Path
from unittest.mock import patch
from ci_scope import ALL, APPLICATION, lanes, select, pr_scope
from continue_validation import parameters
from check_pr import REPO


class ScopeTests(unittest.TestCase):
    def test_documentation_and_labeler(self):
        self.assertEqual(lanes(["README.md", "docs/governance.md", "docs/development.md", "tools/auto-labeler/worker.mjs",
                                ".github/labels.json", ".circleci/policy.py"]), set())

    def test_component_changes(self):
        self.assertEqual(lanes(["extension/session-client.js"]), {"extension", "server"})
        self.assertEqual(lanes(["tools/session-host.test.cjs"]), {"extension", "server"})
        self.assertEqual(lanes(["tools/package-extension.cjs"]), {"extension", "server"})
        self.assertEqual(lanes(["LICENSE.txt"]), APPLICATION)
        self.assertEqual(lanes(["PROJECT-NOTICE.txt"]), APPLICATION)
        self.assertEqual(lanes(["azarSkip.UI/azarSkip.UI/licenses/WPF-UI.txt"]), {"windows", "server"})
        self.assertEqual(lanes(["azarSkip.UI/azarSkip.UI/Core/GuestSessionClient.cs"]), {"windows", "server"})
        self.assertEqual(lanes(["Installer/smoke-v2.ps1"]), {"windows", "server"})
        self.assertEqual(lanes(["tests/GuestSession.Integration/Program.cs"]), {"windows", "server"})
        self.assertEqual(lanes(["server/v2/server.cjs"]), APPLICATION)
        self.assertEqual(lanes(["server/package-lock.json"]), APPLICATION)
        self.assertEqual(lanes(["extension/session-client.js", "Installer/v2-version.txt"]), APPLICATION)

    def test_website_and_shared_inputs(self):
        for path in ("website/index.html", "website/fr/index.html", ".circleci/check_website.py",
                     ".circleci/build_website.py", ".circleci/test_build_website.py",
                     "server/v2/README.md", "CONTRIBUTING.md", "SECURITY.md"):
            self.assertEqual(lanes([path]), {"website"})
        self.assertEqual(lanes(["extension/icons/icon128.png"]), {"extension", "server", "website"})
        self.assertEqual(lanes(["Installer/architectures.json"]), {"server", "windows", "website"})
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


class ContinuationScopeTests(unittest.TestCase):
    def test_documentation_excludes_every_application_executor(self):
        with patch("ci_scope.pr_scope", return_value=frozenset()):
            result = parameters("sha", "feature")
        self.assertEqual({k for k, v in result.items() if v}, set())

    def test_selected_application_lanes_are_forwarded(self):
        with patch("ci_scope.pr_scope", return_value={"server", "windows"}):
            result = parameters("sha", "feature")
        self.assertEqual({k for k, v in result.items() if v}, {"scope-server", "scope-windows"})

    def test_main_and_explicit_builds_keep_full_validation(self):
        for branch, flags in (("main", {}), ("feature", {"force": True}),
                              ("feature", {"installer": True}), ("main", {"candidate": True, "publish": True})):
            with patch("ci_scope.pr_scope") as scope:
                result = parameters("sha", branch, **flags)
                scope.assert_not_called()
                self.assertTrue(all(result["scope-" + lane] for lane in ALL))
                self.assertEqual(result["run-standalone-installer"], flags.get("installer", False))
                self.assertEqual(result["run-candidate"], flags.get("candidate", False))
                self.assertEqual(result["run-publisher"], flags.get("publish", False))

    def test_ambiguous_scope_keeps_every_lane(self):
        with patch("ci_scope.pr_scope", side_effect=ValueError("incomplete metadata")):
            result = parameters("sha", "feature")
        self.assertTrue(all(result["scope-" + lane] for lane in ALL))

    def test_invalid_publication_or_duplicate_installer_requests_rejected(self):
        for branch, flags in (("feature", {"candidate": True}),
                              ("main", {"publish": True}),
                              ("main", {"installer": True, "candidate": True})):
            with self.assertRaises(ValueError):
                parameters("sha", branch, **flags)


    def test_automatic_only_on_main_with_new_plan(self):
        from release_candidate import NoRelease
        with patch("continue_validation.current_plan", return_value={}) as plan:
            self.assertTrue(parameters("sha", "main", automatic=True)["run-publisher"])
            self.assertFalse(parameters("sha", "feature", automatic=True)["run-publisher"])
            plan.assert_called_once()
        with patch("continue_validation.current_plan", side_effect=NoRelease("no changes")):
            self.assertFalse(parameters("sha", "main", automatic=True)["run-candidate"])

    def test_superseded_automatic_pipeline_still_validates_but_does_not_publish(self):
        from release_candidate import StaleMain
        with patch("continue_validation.current_plan", side_effect=StaleMain("superseded")):
            result = parameters("sha", "main", automatic=True, deploy_relay=True)
        self.assertTrue(all(result["scope-" + lane] for lane in ALL))
        self.assertFalse(result["run-candidate"])
        self.assertFalse(result["run-publisher"])
        self.assertNotIn("run-extension-publisher", result)
        self.assertNotIn("run-relay-deploy", result)

    def test_extension_publication_does_not_require_windows_candidate(self):
        from release_candidate import NoRelease
        with patch("continue_validation.current_plan", side_effect=NoRelease("no Windows inputs")):
            result = parameters("sha", "main", automatic=True)
            self.assertTrue(result["run-extension-publisher"])
            self.assertFalse(result["run-candidate"])
            self.assertFalse(result["run-publisher"])
        self.assertNotIn("run-extension-publisher", parameters("sha", "main", installer=True, automatic=True))
        self.assertNotIn("run-extension-publisher", parameters("sha", "main", automatic=False))

    def test_explicit_windows_publication_requires_extension_publisher(self):
        for flags in ({"publish": True}, {"publish_release": True}):
            result = parameters("sha", "main", candidate=True, **flags)
            self.assertTrue(result["run-publisher"])
            self.assertTrue(result["run-extension-publisher"])
        self.assertNotIn("run-extension-publisher", parameters("sha", "main", candidate=True))

    def test_windows_publication_waits_for_extension_job(self):
        config = Path(__file__).with_name("continue.yml").read_text(encoding="utf-8")
        workflow = config.split("\nworkflows:", 1)[1]
        publish = workflow.split("      - publish-private-release:", 1)[1].split("\n      - ", 1)[0]
        self.assertIn("            - verify-release-candidate", publish)
        self.assertIn("            - publish-extension", publish)

    def test_promotion_freezes_signed_target_and_does_not_build(self):
        with patch("continue_validation.select_promotion", return_value=("2.1.0", "a" * 64)) as target, \
             patch("continue_validation.current_plan") as plan:
            result = parameters("sha", "main", promote_prerelease=True, automatic=True)
            self.assertEqual(result["target-promotion-version"], "2.1.0")
            self.assertEqual(result["target-approval-commitment"], "a" * 64)
            self.assertFalse(result["run-candidate"])
            self.assertFalse(result["run-publisher"])
            target.assert_called_once()
            plan.assert_not_called()

    def test_promotion_rejects_invalid_branch_flags_or_digest(self):
        with patch("continue_validation.select_promotion", return_value=("2.1.0", "bad")) as target:
            for branch, values in (("feature", {}), ("main", {"candidate": True}),
                                   ("main", {"installer": True})):
                with self.assertRaises(ValueError):
                    parameters("sha", branch, promote_prerelease=True, **values)
            target.assert_not_called()
            with self.assertRaisesRegex(ValueError, "Invalid signed promotion digest"):
                parameters("sha", "main", promote_prerelease=True)


    def test_renewal_is_a_dedicated_main_workflow(self):
        with patch("continue_validation.current_plan") as plan, patch("continue_validation.select_promotion") as promotion:
            self.assertEqual(parameters("sha", "main", automatic=True, renew_manifests=True,
                                        deploy_relay=True), {"run-manifest-renewal": True})
            plan.assert_not_called()
            promotion.assert_not_called()
        for branch, flags in (("feature", {"automatic": True}), ("main", {}),
                              ("main", {"automatic": True, "candidate": True}),
                              ("main", {"automatic": True, "promote_prerelease": True})):
            with self.assertRaises(ValueError):
                parameters("sha", branch, renew_manifests=True, **flags)

    def test_website_deployment_is_opt_in_and_waits_for_publication_workflow(self):
        from release_candidate import NoRelease, StaleMain
        self.assertTrue(parameters("sha", "main", deploy_website=True)["run-website-deploy"])
        self.assertNotIn("run-website-deploy", parameters("sha", "main"))
        self.assertNotIn("run-website-deploy", parameters("sha", "feature", deploy_website=True))
        self.assertNotIn("run-website-deploy", parameters("sha", "main", installer=True, deploy_website=True))
        self.assertNotIn("run-website-deploy", parameters("sha", "main", candidate=True, deploy_website=True))
        with patch("continue_validation.current_plan", side_effect=NoRelease("no changes")):
            self.assertTrue(parameters("sha", "main", automatic=True, deploy_website=True)["run-website-deploy"])
        with patch("continue_validation.current_plan", side_effect=StaleMain("superseded")):
            self.assertNotIn("run-website-deploy", parameters("sha", "main", automatic=True, deploy_website=True))
        with patch("continue_validation.select_promotion", return_value=("2.3.0", "a" * 64)):
            self.assertTrue(parameters("sha", "main", promote_prerelease=True, deploy_website=True)["run-website-deploy"])
        self.assertEqual(parameters("sha", "main", automatic=True, renew_manifests=True, deploy_website=True),
                         {"run-manifest-renewal": True})

    def test_relay_deployment_requires_enabled_main_pipeline(self):
        self.assertTrue(parameters("sha", "main", deploy_relay=True)["run-relay-deploy"])
        self.assertNotIn("run-relay-deploy", parameters("sha", "main"))
        with patch("ci_scope.pr_scope", return_value=set()):
            self.assertNotIn("run-relay-deploy", parameters("sha", "feature", deploy_relay=True))
        self.assertNotIn("run-relay-deploy", parameters("sha", "main", installer=True, deploy_relay=True))
        with patch("continue_validation.select_promotion", return_value=("2.0.0", "a" * 64)):
            self.assertNotIn("run-relay-deploy", parameters("sha", "main", promote_prerelease=True, deploy_relay=True))


class TriggerParameterContractTests(unittest.TestCase):
    @staticmethod
    def declarations(filename):
        # Both configuration files use flat pipeline parameter declarations
        # with literal types and defaults. Inspect only that top-level block.
        config = Path(__file__).with_name(filename).read_text(encoding="utf-8")
        block = config.split("\nparameters:\n", 1)[1].split("\njobs:", 1)[0]
        return dict((name, (kind, default)) for name, kind, default in
                    re.findall(r"^  ([\w-]+):\n    type: (\w+)\n    default: ([^\n]+)$", block, re.M))

    def test_explicit_trigger_arguments_are_declared_in_both_configs(self):
        setup = self.declarations("config.yml")
        continuation = self.declarations("continue.yml")
        self.assertEqual(setup["promote-prerelease"], ("boolean", "false"))
        for name, declaration in setup.items():
            self.assertEqual(continuation.get(name), declaration, name)

    def test_computed_parameters_never_resend_original_trigger_arguments(self):
        setup = self.declarations("config.yml")
        continuation = self.declarations("continue.yml")
        for flags in ({}, {"force": True}, {"installer": True},
                      {"candidate": True, "publish": True},
                      {"candidate": True, "publish_release": True},
                      {"promote_prerelease": True, "automatic": True},
                      {"deploy_relay": True}, {"deploy_website": True}, {"automatic": True, "renew_manifests": True}):
            with self.subTest(flags=flags), patch(
                    "continue_validation.select_promotion", return_value=("2.1.0", "a" * 64)):
                result = parameters("sha", "main", **flags)
                self.assertFalse(result.keys() & setup.keys())
                self.assertLessEqual(result.keys(), continuation.keys())
