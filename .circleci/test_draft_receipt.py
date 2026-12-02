import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from check_pr import REPO, API
from draft_receipt import marked_body, recoverable_draft
from release_candidate import reconciled_releases, plan_from_releases, NoRelease

SHA = "a" * 40
TAG = "v2.2.1"
NAME = "Azar Remote 2.2.1"
ASSET = "AzarRemote-2.2.1-Setup.exe"
INFO = {"size": 7, "sha256": hashlib.sha256(b"fixture").hexdigest()}


class DraftRecoveryTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.tmp.cleanup)
        cls.key = Path(cls.tmp.name) / "test-key.pem"
        cls.public = subprocess.check_output(["node", "-e",
            """const c=require('node:crypto'),f=require('node:fs');
            const {privateKey,publicKey}=c.generateKeyPairSync('rsa',{modulusLength:3072});
            f.writeFileSync(process.argv[1],privateKey.export({type:'pkcs8',format:'pem'}));
            process.stdout.write(publicKey.export({type:'spki',format:'der'}).toString('base64'));""",
            str(cls.key)], text=True)

    def setUp(self):
        env = patch.dict(os.environ, {"V2UpdatePublicKey": self.public})
        env.start()
        self.addCleanup(env.stop)
        self.body = marked_body(REPO, {"tag": TAG, "sha": SHA}, NAME, "Release notes",
                                {ASSET: (None, INFO)}, self.key)
        self.asset = {"id": 12, "name": ASSET, "state": "uploaded", "size": 7,
                      "digest": "sha256:" + INFO["sha256"]}
        self.draft = {"id": 7, "tag_name": TAG, "target_commitish": SHA, "name": NAME,
                      "body": self.body, "draft": True, "prerelease": True, "assets": []}

    def test_receipt_authenticates_partial_upload_without_authorizing_publication(self):
        self.assertTrue(recoverable_draft(self.draft))
        self.assertTrue(recoverable_draft({**self.draft, "assets": [self.asset]}))
        self.assertTrue(recoverable_draft({**self.draft, "assets": [
            {**self.asset, "state": "starter", "size": 0, "digest": None}]}))
        for changed in ({"draft": False}, {"body": "manual release"}, {"name": "Edited"},
                        {"body": self.body.replace("Release notes", "Edited notes")},
                        {"target_commitish": "b" * 40}, {"tag_name": "v2.2.2"},
                        {"assets": [{**self.asset, "digest": "sha256:" + "b" * 64}]},
                        {"assets": [{**self.asset, "name": "manual.zip"}]},
                        {"assets": [self.asset, self.asset]}):
            with self.subTest(changed=changed):
                self.assertFalse(recoverable_draft({**self.draft, **changed}))
        with patch.dict(os.environ, {"V2UpdatePublicKey": ""}):
            self.assertFalse(recoverable_draft(self.draft))

    def test_read_only_plan_ignores_owned_unpublished_draft(self):
        stable = {"tag_name": "v2.2.0", "draft": False, "prerelease": False}
        old = "b" * 40
        with patch("release_candidate.verified_stable", return_value={
                "source": old, "version": "2.2.0", "minimum_supported_version": "2.0.0"}), \
             patch("release_candidate.collect_decisions", return_value=[]):
            with self.assertRaises(NoRelease):
                plan_from_releases(SHA, [stable, self.draft], {(2,2,0): old})
            with self.assertRaisesRegex(ValueError, "existing release draft"):
                plan_from_releases(SHA, [stable, {**self.draft, "body": "manual"}], {(2,2,0): old})

    def test_multi_architecture_draft_authenticates_complete_allocation(self):
        names = ["AzarRemote-Extension-1.16.3.zip", "AzarRemote-Extension-1.16.3.zip.sha256"]
        for suffix in ("", "_x86", "_arm64"):
            name = f"AzarRemote-2.2.1-Setup{suffix}.exe"
            names.extend((name, name + ".sha256", f"preview{suffix}.json", f"stable{suffix}.json"))
        expected = {name: (None, INFO) for name in names}
        def signed(expected):
            return marked_body(REPO, {"tag": TAG, "sha": SHA}, NAME, "Release notes", expected, self.key)
        asset = {**self.asset, "name": "AzarRemote-2.2.1-Setup_arm64.exe"}
        self.assertTrue(recoverable_draft({**self.draft, "body": signed(expected), "assets": [asset]}))
        del expected["stable_arm64.json"]
        self.assertFalse(recoverable_draft({**self.draft, "body": signed(expected), "assets": [asset]}))

    def test_compact_draft_requires_exact_asset_set(self):
        names = ["SHA256SUMS.txt"]
        for suffix in ("", "_x86", "_arm64"):
            names.extend((f"AzarRemote-2.2.1-Setup{suffix}.exe", f"preview{suffix}.json", f"stable{suffix}.json"))
        expected = {name: (None, INFO) for name in names}
        def signed(assets):
            return marked_body(REPO, {"tag": TAG, "sha": SHA}, NAME, "Release notes", assets, self.key)
        self.assertTrue(recoverable_draft({**self.draft, "body": signed(expected)}))
        for name in names:
            partial = {key: value for key, value in expected.items() if key != name}
            self.assertFalse(recoverable_draft({**self.draft, "body": signed(partial)}))

    def test_serial_publisher_reclaims_interrupted_draft(self):
        repo = {"full_name": REPO, "private": True}
        draft = {**self.draft, "assets": [self.asset]}
        with patch("release_candidate.pages", return_value=[draft]), \
             patch("release_candidate.exact_main", return_value=SHA), \
             patch("release_candidate.git", return_value=""), \
             patch("release_candidate.request", side_effect=[[draft], repo, draft, None]) as request:
            self.assertEqual(reconciled_releases(new_tag=TAG), [])
            self.assertEqual(request.call_args.args, (API + "/releases/7", "DELETE"))

    def test_listing_is_reconciled_before_any_deletion(self):
        published = {"id": 8, "tag_name": "v2.2.0", "prerelease": False, "draft": False}
        with patch("release_candidate.pages", return_value=[published, self.draft]), \
             patch("release_candidate.request", return_value=[self.draft]) as request:
            with self.assertRaisesRegex(ValueError, "credentials disagree"):
                reconciled_releases(new_tag=TAG)
            self.assertEqual(request.call_count, 1)

    def test_manual_or_changed_draft_is_not_deleted(self):
        repo = {"full_name": REPO, "private": True}
        for listed, current in (({**self.draft, "body": "manual"}, self.draft),
                                (self.draft, {**self.draft, "draft": False}),
                                (self.draft, {**self.draft, "assets": [self.asset]})):
            with self.subTest(listed=listed, current=current), \
                 patch("release_candidate.pages", return_value=[listed]), \
                 patch("release_candidate.exact_main", return_value=SHA), \
                 patch("release_candidate.git", return_value=""), \
                 patch("release_candidate.request", side_effect=[[listed], repo, current]) as request:
                with self.assertRaises(ValueError):
                    reconciled_releases(new_tag=TAG)
                self.assertFalse(any(len(call.args)>1 and call.args[1]=="DELETE"
                                     for call in request.call_args_list))


if __name__ == "__main__":
    unittest.main()
