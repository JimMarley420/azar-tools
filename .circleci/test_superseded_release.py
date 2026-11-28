import contextlib
import io
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import release_candidate as candidate

SHA = "a" * 40


class SupersededReleaseTests(unittest.TestCase):
    def test_stale_plan_writes_only_a_skip_receipt(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(candidate, "ROOT", Path(tmp) / "workspace"), \
             patch.dict(os.environ, {"CIRCLE_SHA1": SHA}), \
             patch.object(candidate, "current_plan", side_effect=candidate.StaleMain("superseded")):
            candidate.run_command(["plan"])
            self.assertEqual(json.loads((candidate.ROOT / "release-plan.json").read_text()),
                             {"sha": SHA, "superseded": True})
            self.assertEqual(list(candidate.ROOT.iterdir()), [candidate.ROOT / "release-plan.json"])

    def test_stale_verify_and_publish_skip_even_if_no_installer_was_built(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(candidate, "ROOT", Path(tmp)), \
             patch.object(candidate, "current_plan", side_effect=candidate.StaleMain("superseded")), \
             patch.object(candidate, "request") as request:
            for command in ("verify", "publish", "publish-prerelease"):
                with self.subTest(command=command), contextlib.redirect_stderr(io.StringIO()) as log:
                    candidate.run_command([command])
                    self.assertIn("skipped", log.getvalue())
            request.assert_not_called()

    def test_skip_receipt_cannot_be_published_as_a_real_candidate(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(candidate, "ROOT", Path(tmp)), \
             patch.object(candidate, "current_plan", return_value={"sha": SHA, "release": True}), \
             patch.object(candidate, "request") as request:
            (candidate.ROOT / "release-plan.json").write_text(json.dumps({"sha": SHA, "superseded": True}))
            with self.assertRaisesRegex(ValueError, "Release plan changed"):
                candidate.run_command(["publish"])
            request.assert_not_called()

    def test_real_failures_and_explicit_promotion_still_fail(self):
        for name, function in (("verify", "verify_bundle"), ("publish", "publish")):
            with self.subTest(command=name), patch.object(candidate, function, side_effect=ValueError("invalid asset")):
                with self.assertRaisesRegex(ValueError, "invalid asset"):
                    candidate.run_command([name])
        with patch.object(candidate, "promote_release", side_effect=candidate.StaleMain("superseded")):
            with self.assertRaises(candidate.StaleMain):
                candidate.run_command(["promote"])


if __name__ == "__main__":
    unittest.main()
