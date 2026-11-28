import hashlib
import io
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import zipfile

from extension_release import (ASSET_PREFIX, build_zip, historical_package, ledger,
                               publish, same_version, verify_migration, version, zip_contents)

SHA = "a" * 40


class ExtensionReleaseTests(unittest.TestCase):
    def test_canonical_numeric_order(self):
        self.assertGreater(version("1.10.0"), version("1.9.99"))
        for value in ("0.0.0", "01.2.3", "1.2.65536", "1.2", "1.2.3-preview", "1.2.3\n"):
            with self.subTest(value=value), self.assertRaises(ValueError):
                version(value)

    def test_archive_is_deterministic_and_contains_real_packaged_manifest(self):
        with tempfile.TemporaryDirectory() as first, tempfile.TemporaryDirectory() as second:
            text, assets = build_zip(Path(first))
            again, duplicate = build_zip(Path(second))
            self.assertEqual(text, again)
            self.assertEqual(set(assets), {ASSET_PREFIX + text + ".zip", ASSET_PREFIX + text + ".zip.sha256"})
            for name, (path, info) in assets.items():
                self.assertEqual(path.read_bytes(), duplicate[name][0].read_bytes())
                self.assertEqual(info["sha256"], hashlib.sha256(path.read_bytes()).hexdigest())
            entries = zip_contents(assets[ASSET_PREFIX + text + ".zip"][0].read_bytes())
            self.assertEqual(entries["manifest.json"], Path("extension/manifest.json").read_bytes())
            for notice in ("LICENSE.txt", "PROJECT-NOTICE.txt"):
                self.assertEqual(entries[notice], Path(notice).read_bytes())
            self.assertNotIn("popup.js", entries)
            self.assertNotIn("webrtc-ip.js", entries)

    def test_ledger_and_idempotency_reject_missing_assets_and_changed_bytes(self):
        text = "1.15.0"
        name = ASSET_PREFIX + text + ".zip"
        info = {"size": 7, "sha256": "b" * 64}
        assets = {key: (None, info) for key in (name, name + ".sha256")}
        remote = [{"name": key, "state": "uploaded", "size": 7, "digest": "sha256:" + info["sha256"]} for key in assets]
        release = {"tag_name": "extension-v" + text, "draft": False, "prerelease": False, "assets": remote}
        tags = {(1, 15, 0): SHA}
        self.assertEqual(ledger([release], tags), {(1, 15, 0): release})
        same_version(release, assets)
        with self.assertRaises(ValueError):
            ledger([], tags)
        with self.assertRaises(ValueError):
            ledger([{**release, "assets": remote[:1]}], tags)
        with self.assertRaises(ValueError):
            ledger([{**release, "prerelease": True}], tags)
        with self.assertRaisesRegex(ValueError, "version reused"):
            same_version(release, {**assets, name: (None, {**info, "sha256": "c" * 64})})

    def test_explicit_windows_publication_retains_repository_gate(self):
        with patch.dict(os.environ, {"AZAR_RELEASES_ENABLED": "false"}), \
             patch("extension_release.exact_main", return_value=SHA), \
             patch("extension_release.require_release_repo", side_effect=ValueError("repository denied")) as gate:
            with self.assertRaisesRegex(ValueError, "Automatic release publication is disabled"):
                publish()
            gate.assert_not_called()
            with self.assertRaisesRegex(ValueError, "repository denied"):
                publish(for_windows=True)
            gate.assert_called_once()

    def test_publish_initial_standalone_and_same_version_noop(self):
        name = ASSET_PREFIX + "1.15.0.zip"
        info = {"size": 7, "sha256": "b" * 64}
        assets = {key: (Path(key), info) for key in (name, name + ".sha256")}
        remote = [{"name": key, "state": "uploaded", "size": 7, "digest": "sha256:" + info["sha256"]} for key in assets]
        release = {"tag_name": "extension-v1.15.0", "draft": False, "prerelease": False, "assets": remote}
        with patch.dict(os.environ, {"AZAR_RELEASES_ENABLED": "true"}), \
             patch("extension_release.exact_main", return_value=SHA), \
             patch("extension_release.require_release_repo"), \
             patch("extension_release.git", return_value="false"), \
             patch("extension_release.remote_tags", return_value={}) as tags, \
             patch("extension_release.reconciled_releases", return_value=[]) as releases, \
             patch("extension_release.pages", return_value=[]), \
             patch("extension_release.build_zip", return_value=("1.15.0", assets)), \
             patch("extension_release.upload_release") as upload:
            publish()
            upload.assert_called_once_with({"version": "1.15.0", "tag": "extension-v1.15.0",
                                            "sha": SHA, "channel": "stable"}, assets,
                                           "## Browser extension\n\nStandalone ZIP distribution for the Azar Remote host.",
                                           extension=True)
            upload.reset_mock()
            tags.return_value = {(1, 15, 0): SHA}
            releases.return_value = [release]
            publish()
            upload.assert_not_called()

    def test_historical_package_uses_extension_version_not_windows_version(self):
        older = {"tag_name": "v3.0.0", "draft": False, "prerelease": False,
                 "assets": [{"name": "AzarRemote-Chromium-1.9.0.zip"}]}
        newer = {"tag_name": "v2.2.0", "draft": False, "prerelease": False,
                 "assets": [{"name": "AzarRemote-Chromium-1.10.0.zip"}]}
        self.assertEqual(historical_package([older, newer])[0], (1, 10, 0))

    def test_migration_allows_same_contents_not_changed_contents(self):
        def archive(data):
            buffer = io.BytesIO()
            with zipfile.ZipFile(buffer, "w") as z:
                z.writestr("manifest.json", data)
            return buffer.getvalue()
        previous = archive(b"old")
        asset = {"size": len(previous), "digest": "sha256:" + hashlib.sha256(previous).hexdigest()}
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "new.zip"
            path.write_bytes(previous)
            with patch("extension_release.open_asset", return_value=io.BytesIO(previous)):
                verify_migration(asset, path)
            path.write_bytes(archive(b"changed"))
            with patch("extension_release.open_asset", return_value=io.BytesIO(previous)):
                with self.assertRaisesRegex(ValueError, "increasing"):
                    verify_migration(asset, path)


if __name__ == "__main__":
    unittest.main()
