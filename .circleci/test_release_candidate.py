import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from release_candidate import validated_assets, verify_remote_asset, publish

SHA = "a" * 40
WORKFLOW = "11111111-1111-4111-8111-111111111111"
PLAN = {"version": "2.0.0", "tag": "v2.0.0", "release": True, "sha": SHA}


class CandidateTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        (self.root / "windows").mkdir()
        self.setup = self.root / "windows/AzarRemote-2.0.0-Setup.exe"
        self.setup.write_bytes(b"fixture")
        self.sha = hashlib.sha256(b"fixture").hexdigest()
        self.receipt = {"commit": SHA, "version": "2.0.0", "workflow": WORKFLOW, "job": 123,
                        "size": 7, "sha256": self.sha, "updateBaseUrl": "https://updates.example/v2/",
                        "updateKeySha256": "b" * 64}
        self.save()
        self.setup.with_suffix(".exe.sha256").write_text(self.sha + "  " + self.setup.name + "\n")
        (self.root / "release-plan.json").write_text(json.dumps(PLAN))
        (self.root / "AzarRemote-Chromium-1.14.0.zip").write_bytes(b"zip fixture")

    def save(self):
        (self.root / "windows/candidate.json").write_text(json.dumps(self.receipt))

    def verify(self, **kwargs):
        return validated_assets(self.root, PLAN, "1.14.0", WORKFLOW, **kwargs)

    def test_exact_bundle(self):
        self.assertEqual(len(self.verify(publish=True)), 5)

    def test_wrong_artifact_rejected(self):
        self.setup.write_bytes(b"changed")
        with self.assertRaisesRegex(ValueError, "receipt"):
            self.verify()

    def test_wrong_workflow_rejected(self):
        self.receipt["workflow"] = "22222222-2222-4222-8222-222222222222"
        self.save()
        with self.assertRaisesRegex(ValueError, "receipt"):
            self.verify()

    def test_publish_requires_configured_trust(self):
        self.receipt["updateKeySha256"] = None
        self.save()
        self.assertEqual(len(self.verify()), 5)
        with self.assertRaisesRegex(ValueError, "update trust"):
            self.verify(publish=True)

    def test_remote_digest_required(self):
        info = {"size": 7, "sha256": self.sha}
        good = {"name": self.setup.name, "state": "uploaded", "size": 7, "digest": "sha256:" + self.sha}
        verify_remote_asset(good, self.setup.name, info)
        with self.assertRaises(ValueError):
            verify_remote_asset({**good, "digest": None}, self.setup.name, info)

    @patch("release_candidate.verify_bundle", return_value=(PLAN, {}))
    @patch("release_candidate.request", return_value={"full_name": "JimMarley420/azar-tools", "private": False})
    def test_public_repository_never_publishes(self, request, bundle):
        with self.assertRaisesRegex(ValueError, "private prereleases"):
            publish()
        self.assertEqual(request.call_count, 1)

    @patch("release_candidate.verify_bundle", return_value=(PLAN, {}))
    @patch("release_candidate.request", side_effect=[{"full_name": "JimMarley420/azar-tools", "private": True}, [{"draft": True}]])
    def test_existing_draft_never_overwritten(self, request, bundle):
        with self.assertRaisesRegex(ValueError, "draft already exists"):
            publish()
        self.assertEqual(request.call_count, 2)
