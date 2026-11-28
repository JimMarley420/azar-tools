import hashlib
import io
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import zipfile

from extension_release import (ASSET_PREFIX, build_zip, historical_package, ledger,
                               same_version, verify_migration, version, zip_contents)

SHA = "a" * 40


class ExtensionReleaseTests(unittest.TestCase):
    def test_canonical_numeric_order(self):
        self.assertGreater(version("1.10.0"), version("1.9.99"))
        for value in ("01.2.3", "1.2.65536", "1.2", "1.2.3-preview", "1.2.3\n"):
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
        with self.assertRaisesRegex(ValueError, "digest mismatch"):
            same_version(release, {**assets, name: (None, {**info, "sha256": "c" * 64})})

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
