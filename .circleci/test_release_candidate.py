import hashlib
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from base64 import b64encode

from release_candidate import bundled_extension_assets, StaleMain, API, UPLOAD, require_release_repo, validated_assets, verify_remote_asset, publish, upload_release, plan_from_releases, promotion_target, release_identity, select_promotion, signed_assets, release_notes, approval_digest, release_architectures, upload_promotion

TAG = "v2.0.0"

SHA = "a" * 40
WORKFLOW = "11111111-1111-4111-8111-111111111111"
ARCH_FIXTURES = {"x64": ("", "0x8664"), "x86": ("_x86", "0x014C"), "arm64": ("_arm64", "0xAA64")}
PUBLIC_BYTES = b"test public key bytes for receipt validation"
PLAN = {"version": "2.0.0", "tag": "v2.0.0", "release": True, "sha": SHA, "channel": "prerelease"}


class CandidateTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        key = patch('release_candidate.signing_key')
        self.addCleanup(key.stop)
        key.start()
        marker = patch('release_candidate.marked_body', side_effect=lambda repo, data, name, notes, assets, key: notes)
        self.addCleanup(marker.stop)
        marker.start()
        self.root = Path(self.tmp.name)
        self.setup = self.root / "windows/x64/AzarRemote-2.0.0-Setup.exe"
        self.sha = hashlib.sha256(b"fixture").hexdigest()
        self.plan = self.root / "release-plan.json"
        self.plan.write_text(json.dumps(PLAN))
        self.receipts = {}
        env = patch.dict(os.environ, V2UpdatePublicKey=b64encode(PUBLIC_BYTES).decode())
        self.addCleanup(env.stop)
        env.start()
        for arch, (suffix, machine) in ARCH_FIXTURES.items():
            path = self.root / "windows" / arch / f"AzarRemote-2.0.0-Setup{suffix}.exe"
            path.parent.mkdir(parents=True)
            artifact = b"fixture" if arch == "x64" else arch.encode()
            path.write_bytes(artifact)
            digest = hashlib.sha256(artifact).hexdigest()
            self.receipts[arch] = {
                "commit": SHA, "version": "2.0.0", "workflow": WORKFLOW, "job": 123,
                "size": len(artifact), "sha256": digest, "updateRepository": "JimMarley420/azar-tools",
                "updateKeySha256": hashlib.sha256(PUBLIC_BYTES).hexdigest(),
                "planSha256": hashlib.sha256(self.plan.read_bytes()).hexdigest(),
                "architecture": arch, "installer": path.name, "peMachine": machine,
                "smoke": "incompatible-host-rejected" if arch == "arm64" else "native-startup",
            }
            self.save(arch)
            path.with_suffix(".exe.sha256").write_text(digest + "  " + path.name + "\n")
        self.receipt = self.receipts["x64"]

    def save(self, arch="x64"):
        (self.root / "windows" / arch / "candidate.json").write_text(json.dumps(self.receipts[arch]))

    def verify(self, **kwargs):
        return validated_assets(self.root, PLAN, WORKFLOW, **kwargs)

    def test_exact_bundle(self):
        self.assertEqual(len(self.verify(publish=True)), 10)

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
        for receipt in self.receipts.values():
            receipt["updateKeySha256"] = None
            self.save(receipt["architecture"])
        with patch.dict(os.environ, V2UpdatePublicKey=""):
            self.assertEqual(len(self.verify()), 10)
            with self.assertRaisesRegex(ValueError, "update trust"):
                self.verify(publish=True)
        with self.assertRaisesRegex(ValueError, "update trust"):
            self.verify()

    def test_mixed_candidate_receipts_and_missing_evidence_are_rejected(self):
        receipt = self.receipts["arm64"]
        for field, value in (("commit", "b" * 40), ("version", "2.1.0"), ("job", 456),
                             ("peMachine", "0x8664"), ("smoke", None), ("updateKeySha256", "a" * 64),
                             ("installer", self.setup.name), ("planSha256", "a" * 64)):
            with self.subTest(field=field):
                original = receipt[field]
                receipt[field] = value
                self.save("arm64")
                with self.assertRaises(ValueError):
                    self.verify()
                receipt[field] = original
        (self.root / "windows/arm64/candidate.json").unlink()
        with self.assertRaisesRegex(ValueError, "candidate files"):
            self.verify()

    def test_remote_digest_required(self):
        info = {"size": 7, "sha256": self.sha}
        good = {"name": self.setup.name, "state": "uploaded", "size": 7, "digest": "sha256:" + self.sha}
        verify_remote_asset(good, self.setup.name, info)
        with self.assertRaises(ValueError):
            verify_remote_asset({**good, "digest": None}, self.setup.name, info)

    @patch("release_candidate.verify_bundle", return_value=(PLAN, {}))
    @patch("release_candidate.request", return_value={"full_name": "JimMarley420/azar-tools", "private": False, "visibility": "public"})
    def test_public_repository_never_publishes_without_explicit_authorization(self, request, bundle):
        with patch.dict(os.environ, {"AZAR_PUBLIC_RELEASES_ENABLED": "false"}):
            with self.assertRaisesRegex(ValueError, "private releases"):
                publish()
        self.assertEqual(request.call_count, 1)
        self.assertEqual(request.call_args.args, (API,))

    def test_public_release_gate_requires_exact_repo_visibility_and_opt_in(self):
        public = {"full_name": "JimMarley420/azar-tools", "private": False, "visibility": "public"}
        private = {**public, "private": True, "visibility": "private"}
        for value in ("", "false", "TRUE", "1", "true"):
            with self.subTest(flag=value), patch.dict(os.environ, {"AZAR_PUBLIC_RELEASES_ENABLED": value}), \
                 patch("release_candidate.request", return_value=private):
                require_release_repo()
            with self.subTest(flag=value), patch.dict(os.environ, {"AZAR_PUBLIC_RELEASES_ENABLED": value}), \
                 patch("release_candidate.request", return_value=public):
                if value == "true":
                    require_release_repo()
                else:
                    with self.assertRaisesRegex(ValueError, "private releases"):
                        require_release_repo()
        for repo in ({**public, "full_name": "other/repo"},
                     {**public, "visibility": "internal"},
                     {**public, "private": True},
                     {**private, "private": None},
                     {"full_name": public["full_name"], "private": False}):
            with self.subTest(repo=repo), patch.dict(os.environ, {"AZAR_PUBLIC_RELEASES_ENABLED": "true"}), \
                 patch("release_candidate.request", return_value=repo):
                with self.assertRaises(ValueError):
                    require_release_repo()

    def test_authorized_public_publication_keeps_verified_bundle_and_upload_path(self):
        public = {"full_name": "JimMarley420/azar-tools", "private": False, "visibility": "public"}
        names = ["preview.json", "preview_x86.json", "preview_arm64.json", "SHA256SUMS.txt"]
        for installer in ("AzarRemote-2.0.0-Setup.exe", "AzarRemote-2.0.0-Setup_x86.exe", "AzarRemote-2.0.0-Setup_arm64.exe"):
            names.append(installer)
        windows = {name: (self.root / name, {"size": 7, "sha256": self.sha}) for name in names}
        extension = {name: (self.root / name, {"size": 7, "sha256": self.sha})
                     for name in ("AzarRemote-Extension-1.16.2.zip", "AzarRemote-Extension-1.16.2.zip.sha256")}
        with patch.dict(os.environ, {"AZAR_PUBLIC_RELEASES_ENABLED": "true"}), \
             patch("release_candidate.verify_bundle", return_value=(PLAN, {})) as bundle, \
             patch("release_candidate.request", return_value=public), \
             patch("release_candidate.reconcile_allocation", return_value=[]) as ledger, \
             patch("release_candidate.release_notes", return_value="Changes"), \
             patch("release_candidate.signed_assets", return_value=windows) as signing, \
             patch("release_candidate.bundled_extension_assets", return_value=extension) as bundled, \
             patch("release_candidate.upload_release") as upload:
            publish()
            bundle.assert_called_once_with(publish=True)
            ledger.assert_called_once_with(PLAN)
            signing.assert_called_once()
            bundled.assert_called_once()
            upload.assert_called_once_with(PLAN, windows, "Changes")
            upload.reset_mock()
            del windows["preview_arm64.json"]
            with self.assertRaisesRegex(ValueError, "asset set"):
                publish()
            upload.assert_not_called()

    def test_windows_bundle_matches_canonical_extension_bytes_even_without_a_version_bump(self):
        from extension_release import build_zip, version
        canonical = self.root / "canonical"
        canonical.mkdir()
        text, original = build_zip(canonical)
        numeric = version(text)
        remote = [{"name": name, "state": "uploaded", "size": info["size"], "digest": "sha256:" + info["sha256"]}
                  for name, (_, info) in original.items()]
        release = {"tag_name": "extension-v" + text, "draft": False, "prerelease": False, "assets": remote}
        unrelated = {"tag_name": "v2.0.0", "assets": []}
        with patch("extension_release.remote_tags", return_value={numeric: SHA}), \
             patch("release_candidate.pages", return_value=[unrelated, release]):
            for attempt in range(2):
                root = self.root / str(attempt)
                root.mkdir()
                assets = bundled_extension_assets(root)
                self.assertEqual(set(assets), set(original))
                for name, (path, info) in assets.items():
                    self.assertEqual(info, original[name][1])
                    self.assertEqual(path.read_bytes(), original[name][0].read_bytes())
        for index, assets in enumerate(([], remote[:1], [{**remote[0], "digest": "sha256:" + "0" * 64}, remote[1]])):
            root = self.root / ("invalid-" + str(index))
            root.mkdir()
            with patch("extension_release.remote_tags", return_value={numeric: SHA}), \
                 patch("release_candidate.pages", return_value=[{**release, "assets": assets}]):
                with self.assertRaises(ValueError):
                    bundled_extension_assets(root)
        root = self.root / "missing"
        root.mkdir()
        with patch("extension_release.remote_tags", return_value={}), \
             patch("release_candidate.pages", return_value=[]):
            with self.assertRaisesRegex(ValueError, "Publish the current extension"):
                bundled_extension_assets(root)

    @patch("release_candidate.pages", return_value=[])
    @patch("release_candidate.verify_bundle", return_value=(PLAN, {}))
    @patch("release_candidate.request", side_effect=[{"full_name": "JimMarley420/azar-tools", "private": True}, [{"draft": True}]])
    def test_existing_draft_never_overwritten(self, request, bundle, pages):
        with self.assertRaisesRegex(ValueError, "draft already exists"):
            publish()
        self.assertEqual(request.call_count, 2)

    def test_publish_only_after_verified_upload(self):
        path = self.setup
        info = {"size": 7, "sha256": self.sha}
        assets = {path.name: (path, info)}
        remote = {"name": path.name, "state": "uploaded", "size": 7, "digest": "sha256:" + self.sha}
        repo = {"full_name": "JimMarley420/azar-tools", "private": True}
        draft = {"id": 7, "tag_name": TAG, "draft": True, "prerelease": True,
                 "target_commitish": SHA, "assets": [remote], "name": "Azar Remote 2.0.0",
                 "body": "## Changes\n\n- Session improvements"}
        responses = [draft, remote, draft, repo, {**draft, "draft": False}]
        with patch("release_candidate.exact_main", return_value=SHA), \
             patch("release_candidate.git", return_value=""), \
             patch("release_candidate.request", side_effect=responses) as request:
            upload_release(PLAN, assets, "## Changes\n\n- Session improvements")
            calls = request.call_args_list
            self.assertEqual(len(calls), 5)
            self.assertEqual(calls[0].args[:2], (API + "/releases", "POST"))
            self.assertEqual(calls[0].args[2]["draft"], True)
            self.assertEqual(calls[0].args[2]["target_commitish"], SHA)
            self.assertEqual(calls[0].args[2]["body"], "## Changes\n\n- Session improvements")
            self.assertTrue(calls[1].args[0].startswith(UPLOAD + "7/assets?"))
            self.assertEqual(calls[1].kwargs["asset"], path)
            self.assertEqual(calls[-1].args, (API + "/releases/7", "PATCH",
                                             {"draft": False, "prerelease": True, "make_latest": "false",
                                              "body": "## Changes\n\n- Session improvements"}))

    def test_stale_main_before_draft_creation_does_not_write(self):
        with patch("release_candidate.exact_main", side_effect=StaleMain("superseded")), \
             patch("release_candidate.request") as request:
            with self.assertRaises(StaleMain):
                upload_release(PLAN, {}, "Changes")
            request.assert_not_called()

    def test_stale_main_after_verified_upload_discards_only_own_untagged_draft(self):
        info = {"size": 7, "sha256": self.sha}
        assets = {self.setup.name: (self.setup, info)}
        remote = {"id": 23, "name": self.setup.name, "state": "uploaded",
                  "size": 7, "digest": "sha256:" + self.sha}
        repo = {"full_name": "JimMarley420/azar-tools", "private": True}
        draft = {"id": 7, "tag_name": TAG, "draft": True, "prerelease": True,
                 "target_commitish": SHA, "assets": [remote], "name": "Azar Remote 2.0.0", "body": "Changes"}
        for changed in (None, {**draft, "draft": False}, {**draft, "body": "Edited"},
                        {**draft, "assets": [{**remote, "id": 24}]}):
            with self.subTest(changed=changed), \
                 patch("release_candidate.exact_main", side_effect=[SHA, StaleMain("superseded")]), \
                 patch("release_candidate.git", return_value=""), \
                 patch("release_candidate.request", side_effect=[draft, remote, draft, repo, repo,
                       changed or draft, None]) as request:
                with self.assertRaisesRegex(ValueError, "superseded" if changed is None else "changed"):
                    upload_release(PLAN, assets, "Changes")
                writes = [call.args[:2] for call in request.call_args_list if len(call.args) > 1]
                self.assertNotIn((API + "/releases/7", "PATCH"), writes)
                self.assertEqual((API + "/releases/7", "DELETE") in writes, changed is None)

    def test_stale_main_does_not_delete_draft_with_existing_tag(self):
        info = {"size": 7, "sha256": self.sha}
        asset = {"id": 23, "name": self.setup.name, "state": "uploaded",
                 "size": 7, "digest": "sha256:" + self.sha}
        repo = {"full_name": "JimMarley420/azar-tools", "private": True}
        draft = {"id": 7, "tag_name": TAG, "draft": True, "prerelease": True,
                 "target_commitish": SHA, "assets": [asset], "name": "Azar Remote 2.0.0", "body": "Changes"}
        with patch("release_candidate.exact_main", side_effect=[SHA, StaleMain("superseded")]), \
             patch("release_candidate.git", side_effect=["", SHA + "\trefs/tags/" + TAG]), \
             patch("release_candidate.request", side_effect=[draft, asset, draft, repo, repo, draft]) as request:
            with self.assertRaisesRegex(ValueError, "already has a tag"):
                upload_release(PLAN, {self.setup.name: (self.setup, info)}, "Changes")
            self.assertFalse(any(len(call.args) > 1 and call.args[1] in ("DELETE", "PATCH")
                                 for call in request.call_args_list))

    def test_bad_upload_leaves_draft_without_publication(self):
        path = self.setup
        assets = {path.name: (path, {"size": 7, "sha256": self.sha})}
        repo = {"full_name": "JimMarley420/azar-tools", "private": True}
        draft = {"id": 7, "tag_name": TAG, "draft": True, "prerelease": True}
        remote = {"name": path.name, "state": "uploaded", "size": 7, "digest": "sha256:" + "b" * 64}
        with patch("release_candidate.exact_main", return_value=SHA), \
             patch("release_candidate.request", side_effect=[draft, remote]) as request:
            with self.assertRaisesRegex(ValueError, "digest mismatch"):
                upload_release(PLAN, assets, "## Changes\n\n- Session improvements")
            self.assertEqual(request.call_count, 2)
            self.assertFalse(any(len(call.args) > 1 and call.args[1] == "PATCH" for call in request.call_args_list))

    @patch("release_candidate.verify_bundle", return_value=({**PLAN, "channel": "stable"}, {}))
    @patch("release_candidate.request")
    def test_stable_route_cannot_publish_through_preview_job(self, request, bundle):
        with self.assertRaisesRegex(ValueError, "Prerelease-only"):
            publish(preview_only=True)
        request.assert_not_called()


    def test_pending_prerelease_cannot_be_bypassed(self):
        old = "b" * 40
        releases = [{"tag_name": "v2.0.0", "draft": False, "prerelease": True}]
        decisions = [{"number": 1, "rank": 1, "policy": "optional"}]
        with patch("release_candidate.collect_decisions", return_value=decisions):
            result = plan_from_releases(SHA, releases, {(2, 0, 0): old})
        self.assertEqual((result["version"], result["channel"]), ("2.0.1", "prerelease"))

    def test_stable_baseline_and_no_duplicate_release(self):
        old = "b" * 40
        releases = [{"tag_name": "v2.1.0", "draft": False, "prerelease": False}]
        signed = {"source": old, "version": "2.1.0", "minimum_supported_version": "2.0.0"}
        decisions = [{"number": 1, "rank": 1, "policy": "optional"}]
        with patch("release_candidate.verified_stable", return_value=signed), \
             patch("release_candidate.collect_decisions", return_value=decisions):
            result = plan_from_releases(SHA, releases, {(2, 1, 0): old})
            self.assertEqual((result["version"], result["minimum_supported_version"], result["channel"]),
                             ("2.1.1", "2.0.0", "stable"))
        with patch("release_candidate.verified_stable", return_value=signed), \
             patch("release_candidate.collect_decisions", return_value=[]):
            with self.assertRaisesRegex(ValueError, "No new Windows"):
                plan_from_releases(SHA, releases, {(2, 1, 0): old})

    def test_extension_releases_do_not_allocate_windows_versions(self):
        old = "b" * 40
        windows = {"tag_name": "v2.1.0", "draft": False, "prerelease": False}
        extension = {"tag_name": "extension-v10.0.0", "draft": False, "prerelease": False}
        draft = {"tag_name": "extension-v10.0.1", "draft": True, "prerelease": True}
        signed = {"source": old, "version": "2.1.0", "minimum_supported_version": "2.0.0"}
        with patch("release_candidate.verified_stable", return_value=signed), \
             patch("release_candidate.collect_decisions", return_value=[]):
            with self.assertRaisesRegex(ValueError, "No new Windows"):
                plan_from_releases(SHA, [extension, windows, draft], {(2, 1, 0): old})
        pending = {"tag_name": "v2.1.1", "draft": False, "prerelease": True}
        self.assertEqual(promotion_target([extension, windows, pending, draft],
                         {(2, 1, 0): old, (2, 1, 1): SHA}, (2, 1, 1)), pending)

    def test_orphan_tag_blocks_allocation(self):
        with self.assertRaisesRegex(ValueError, "Unaccounted release tag"):
            plan_from_releases(SHA, [], {(2, 0, 0): SHA})


    def test_promotion_only_newest_prerelease(self):
        releases = [{"tag_name": "v2.0.0", "draft": False, "prerelease": True},
                    {"tag_name": "v2.0.1", "draft": False, "prerelease": True}]
        tags = {(2,0,0): SHA, (2,0,1): "b"*40}
        self.assertEqual(promotion_target(releases, tags, (2,0,1)), releases[1])
        with self.assertRaisesRegex(ValueError, "newest"):
            promotion_target(releases, tags, (2,0,0))
        with self.assertRaisesRegex(ValueError, "drafts"):
            promotion_target([*releases, {"draft": True}], tags, (2,0,1))

    def test_stable_upload_sets_latest_only_after_verified_assets(self):
        path = self.setup
        info = {"size": 7, "sha256": self.sha}
        asset = {"name": path.name, "state": "uploaded", "size": 7, "digest": "sha256:" + self.sha}
        repo = {"full_name": "JimMarley420/azar-tools", "private": True}
        draft = {"id": 7, "tag_name": TAG, "draft": True, "prerelease": True,
                 "target_commitish": SHA, "assets": [asset], "name": "Azar Remote 2.0.0",
                 "body": "## Changes\n\n- Session improvements"}
        with patch("release_candidate.exact_main", return_value=SHA), \
             patch("release_candidate.git", return_value=""), \
             patch("release_candidate.request", side_effect=[draft, asset, draft, repo,
                   {**draft, "draft": False, "prerelease": False}]) as request:
            upload_release({**PLAN, "channel": "stable"}, {path.name: (path, info)}, "## Changes\n\n- Session improvements")
            self.assertEqual(request.call_args.args[2], {"draft": False, "prerelease": False, "make_latest": "true", "body": "## Changes\n\n- Session improvements"})


    def test_extension_release_never_becomes_windows_latest(self):
        path = self.setup
        info = {"size": 7, "sha256": self.sha}
        asset = {"name": path.name, "state": "uploaded", "size": 7, "digest": "sha256:" + self.sha}
        repo = {"full_name": "JimMarley420/azar-tools", "private": True}
        tag = "extension-v1.15.0"
        draft = {"id": 7, "tag_name": tag, "draft": True, "prerelease": True,
                 "target_commitish": SHA, "assets": [asset], "name": "Azar Remote Extension 1.15.0",
                 "body": "## Changes"}
        with patch("release_candidate.exact_main", return_value=SHA), \
             patch("release_candidate.git", return_value=""), \
             patch("release_candidate.request", side_effect=[draft, asset, draft, repo,
                   {**draft, "draft": False, "prerelease": False}]) as request:
            upload_release({**PLAN, "tag": tag, "version": "1.15.0", "channel": "stable"},
                           {path.name: (path, info)}, "## Changes", extension=True)
            self.assertEqual(request.call_args.args[2], {"draft": False, "prerelease": False, "make_latest": "false", "body": "## Changes"})

    def test_promotion_identity_ignores_download_count_but_not_asset_replacement(self):
        asset = {"id": 23, "name": "preview.json", "state": "uploaded",
                 "size": 7, "digest": "sha256:" + self.sha, "download_count": 1}
        release = {"id": 8, "tag_name": TAG, "draft": False, "prerelease": True, "assets": [asset]}
        downloaded = {**release, "assets": [{**asset, "download_count": 2}]}
        changed = {**release, "assets": [{**asset, "id": 24}]}
        self.assertEqual(release_identity(release), release_identity(downloaded))
        self.assertNotEqual(release_identity(release), release_identity(changed))


    def test_selection_reads_signed_digest_of_latest_only(self):
        latest = {"tag_name": "v2.1.0", "draft": False, "prerelease": True}
        releases = [{"tag_name": TAG, "draft": False, "prerelease": False}, latest]
        tags = {(2, 0, 0): SHA, (2, 1, 0): "b" * 40}
        with patch("release_candidate.exact_main", return_value=SHA), \
             patch("release_candidate.pages", return_value=releases), \
             patch("release_candidate.tag_versions", return_value=tags), \
             patch("release_candidate.verified_manifests", return_value={"x64": {"sha256": self.sha}}) as verify:
            self.assertEqual(select_promotion(), ("2.1.0", self.sha))
            verify.assert_called_once_with(latest, (2, 1, 0), tags, "preview")
            latest["prerelease"] = False
            with self.assertRaisesRegex(ValueError, "not a prerelease"):
                select_promotion()


    def test_historical_release_and_stripped_multi_architecture_release(self):
        names = ("AzarRemote-2.0.0-Setup.exe", "AzarRemote-2.0.0-Setup.exe.sha256", "stable.json")
        historical = {"tag_name": TAG, "assets": [{"name": name} for name in names]}
        with patch("release_candidate.source_has_architectures", return_value=False):
            self.assertEqual(release_architectures(historical, SHA), ("x64",))
        with patch("release_candidate.source_has_architectures", return_value=True), \
             patch("release_candidate.source_has_compact_layout", return_value=False), self.assertRaises(ValueError):
            release_architectures(historical, SHA)

    def test_compact_release_requires_complete_assets_and_signed_checksums(self):
        from release_candidate import verified_manifests
        names = ["SHA256SUMS.txt"]
        signed = {}
        for arch, (suffix, _) in ARCH_FIXTURES.items():
            names.extend((f"AzarRemote-2.0.0-Setup{suffix}.exe", f"preview{suffix}.json", f"stable{suffix}.json"))
            signed[arch] = {"version": "2.0.0", "source": SHA, "policy": "optional",
                            "minimum_supported_version": "0.0.0", "sha256": hashlib.sha256(arch.encode()).hexdigest()}
        release = {"tag_name": TAG, "prerelease": False,
                   "assets": [{"name": name, "state": "uploaded", "size": 100} for name in names]}
        lines = sorted(f'{item["sha256"]}  AzarRemote-2.0.0-Setup{ARCH_FIXTURES[arch][0]}.exe'
                       for arch, item in signed.items())
        checksum = ("\n".join(sorted(lines, key=lambda line: line.split("  ", 1)[1])) + "\n").encode()
        with patch("release_candidate.source_has_architectures", return_value=True), \
             patch("release_candidate.source_has_compact_layout", return_value=True), \
             patch("release_candidate.verified_release", side_effect=lambda *args, architecture, **kw: signed[architecture]), \
             patch("release_candidate.download_manifest", return_value=checksum) as download:
            self.assertEqual(verified_manifests(release, (2, 0, 0), {(2, 0, 0): SHA}, "stable"), signed)
            self.assertEqual(download.call_count, 1)
            for invalid in (checksum + checksum, checksum[:-1], b"0" * 100):
                download.return_value = invalid
                with self.assertRaisesRegex(ValueError, "checksums"):
                    verified_manifests(release, (2, 0, 0), {(2, 0, 0): SHA}, "stable")
            for name in names:
                partial = {**release, "assets": [a for a in release["assets"] if a["name"] != name]}
                with self.subTest(missing=name), self.assertRaises(ValueError):
                    release_architectures(partial, SHA)
            with self.assertRaises(ValueError):
                release_architectures({**release, "assets": release["assets"] + [
                    {"name": "AzarRemote-2.0.0-Setup.exe.sha256"}]}, SHA)

    def test_promotion_commitment_and_interruption(self):
        import copy
        import time
        signed = {arch: {"version": "2.0.0", "source": SHA, "policy": "recommended",
                         "minimum_supported_version": "0.0.0", "size": 7,
                         "sha256": char * 64, "expires": int(time.time()) + 86400}
                  for arch, char in (("x64", "a"), ("x86", "b"), ("arm64", "c"))}
        approved = approval_digest(signed)
        self.assertEqual(approved, approval_digest(dict(reversed(list(signed.items())))))
        for arch in signed:
            modified = {**signed, arch: {**signed[arch], "sha256": "d" * 64}}
            self.assertNotEqual(approved, approval_digest(modified))
        remote = {"id": 4, "tag_name": TAG, "draft": False, "prerelease": True, "assets": []}
        filenames = ("stable.json", "stable_x86.json", "stable_arm64.json")
        staged = {name: (self.root / name, {"size": 12, "sha256": "e" * 64}) for name in filenames}
        written = []
        fail = True
        def request(url, method="GET", asset=None):
            if method == "GET":
                return copy.deepcopy(remote)
            self.assertEqual(method, "POST")
            name = asset.name
            if fail and name == "stable_x86.json":
                remote["assets"].append({"id": 11, "name": name, "state": "starter", "size": 0, "digest": None})
                raise OSError("interrupted")
            item = {"id": 20 + len(written), "name": name, "state": "uploaded", "size": 12, "digest": "sha256:" + "e" * 64}
            written.append(name)
            remote["assets"].append(item)
            return item
        def recover(url, method="GET", asset=None):
            if method == "DELETE":
                self.assertTrue(url.endswith("/11"))
                remote["assets"] = [item for item in remote["assets"] if item["id"] != 11]
                return None
            return request(url, method, asset)
        with patch("release_candidate.request", side_effect=recover), \
             patch("release_candidate.verified_release", side_effect=lambda *a, architecture: signed[architecture]):
            with self.assertRaises(OSError):
                upload_promotion(copy.deepcopy(remote), (2, 0, 0), {(2, 0, 0): SHA}, signed, staged)
            self.assertTrue(remote["prerelease"])
            self.assertEqual(written, ["stable.json"])
            fail = False
            checked = upload_promotion(copy.deepcopy(remote), (2, 0, 0), {(2, 0, 0): SHA}, signed, staged)
            self.assertTrue(checked["prerelease"])
            self.assertEqual(written, list(filenames))
            remote["assets"].pop()
            with patch("release_candidate.verified_release", return_value={**signed["x64"], "sha256": "d" * 64}):
                with self.assertRaisesRegex(ValueError, "differs"):
                    upload_promotion(copy.deepcopy(remote), (2, 0, 0), {(2, 0, 0): SHA}, signed, staged)

    def test_publish_requires_fixed_update_repository(self):
        self.receipt["updateRepository"] = "another/repository"
        self.save()
        with self.assertRaisesRegex(ValueError, "update trust"):
            self.verify(publish=True)


    def test_initial_release_requires_prerelease_approval_without_label(self):
        with patch("release_candidate.collect_decisions", return_value=[
                {"number": 37, "rank": 2, "policy": "required", "prerelease": False}]):
            result = plan_from_releases(SHA, [], {})
        self.assertEqual((result["version"], result["channel"], result["policy"]),
                         ("2.0.0", "prerelease", "required"))

    def test_pending_feature_then_fix_allocates_patch_not_minor(self):
        stable_sha, preview_sha = "b" * 40, "c" * 40
        releases = [{"tag_name": "v2.0.0", "draft": False, "prerelease": False},
                    {"tag_name": "v2.1.0", "draft": False, "prerelease": True}]
        feature = {"number": 1, "rank": 2, "policy": "required", "prerelease": True}
        fix = {"number": 2, "rank": 1, "policy": "optional", "prerelease": False}
        signed = {"source": stable_sha, "version": "2.0.0", "minimum_supported_version": "0.0.0"}
        with patch("release_candidate.verified_stable", return_value=signed), \
             patch("release_candidate.collect_decisions", side_effect=[[fix], [feature, fix]]):
            result = plan_from_releases(SHA, releases, {(2, 0, 0): stable_sha, (2, 1, 0): preview_sha})
        self.assertEqual((result["version"], result["policy"], result["channel"], result["minimum_supported_version"]),
                         ("2.1.1", "required", "prerelease", "2.1.1"))


    def test_signing_retains_evidence_but_only_publishes_downloads_and_manifest(self):
        assets = self.verify(publish=True)
        def sign(*args):
            self.assertEqual(args[0], "preview")
            Path(args[-1]).write_bytes(b"signed manifest fixture")
        with patch("release_candidate.signer", side_effect=sign) as signer:
            result = signed_assets(PLAN, assets, [], self.root, self.root / "key.pem")
        expected = {"SHA256SUMS.txt"}
        checksum_lines = []
        for arch, (suffix, _) in ARCH_FIXTURES.items():
            name = f"AzarRemote-2.0.0-Setup{suffix}.exe"
            expected.update((name, f"preview{suffix}.json"))
            checksum_lines.append(assets[name][1]["sha256"] + "  " + name)
            self.assertTrue(assets[f"{arch}/candidate.json"][0].is_file())
        self.assertEqual(set(result), expected)
        self.assertEqual(result["SHA256SUMS.txt"][0].read_text().splitlines(),
                         sorted(checksum_lines, key=lambda line: line.split("  ", 1)[1]))
        self.assertTrue(assets["release-plan.json"][0].is_file())
        self.assertEqual(signer.call_count, 3)

    def test_release_notes_use_merged_windows_changes_not_internal_pr_body(self):
        data = {**PLAN, "version": "2.1.0", "decisions": [
            {"number": 1, "rank": 0, "policy": None, "prerelease": False},
            {"number": 2, "rank": 1, "policy": "optional", "prerelease": False}]}
        pr = {"number": 2, "title": "fix(windows): restore settings [layout]",
              "body": "Internal implementation notes", "state": "closed",
              "merged_at": "2026-11-28T02:00:00Z", "merge_commit_sha": SHA,
              "base": {"ref": "main", "repo": {"full_name": "JimMarley420/azar-tools"}},
              "labels": [{"name": "update: optional"}], "changed_files": 1}
        with patch("release_candidate.github", return_value=pr) as github, \
             patch("release_candidate.pages", return_value=[{"filename": "azarSkip.UI/GuestSessionWindow.xaml"}]):
            notes = release_notes(data)
            self.assertEqual(notes, "## Changes\n\n- Restore settings \\[layout\\] (#2)")
            github.assert_called_once_with("/pulls/2")
            pr["labels"] = [{"name": "update: required"}]
            with self.assertRaisesRegex(ValueError, "metadata changed"):
                release_notes(data)
