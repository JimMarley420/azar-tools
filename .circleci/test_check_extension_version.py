from pathlib import Path
import shutil
import tempfile
import unittest

from check_extension_version import check_baseline, check_published
from extension_release import ASSET_PREFIX, build_zip


def assets(text, digest):
    name = ASSET_PREFIX + text + ".zip"
    return {key: (Path(key), {"size": 7, "sha256": digest}) for key in (name, name + ".sha256")}


def release(text, digest, *, draft=False, prerelease=False):
    return {"tag_name": "extension-v" + text, "draft": draft, "prerelease": prerelease,
            "assets": [{"name": name, "state": "uploaded", "size": info["size"],
                        "digest": "sha256:" + info["sha256"]} for name, (_, info) in assets(text, digest).items()]}


class ExtensionVersionTests(unittest.TestCase):
    def test_published_same_version_requires_identical_bytes(self):
        published = [release("1.16.2", "a" * 64)]
        check_published("1.16.2", assets("1.16.2", "a" * 64), published)
        with self.assertRaisesRegex(ValueError, "Increase extension/manifest.json above 1.16.2"):
            check_published("1.16.2", assets("1.16.2", "b" * 64), published)
        check_published("1.16.3", assets("1.16.3", "b" * 64), published)

    def test_published_rollback_and_numeric_order(self):
        published = [release("1.9.99", "a" * 64), release("1.10.0", "b" * 64),
                     release("2.0.0", "c" * 64, draft=True), release("3.0.0", "d" * 64, prerelease=True)]
        with self.assertRaisesRegex(ValueError, "older than published"):
            check_published("1.9.99", assets("1.9.99", "a" * 64), published)
        check_published("1.10.0", assets("1.10.0", "b" * 64), published)
        with self.assertRaisesRegex(ValueError, "No published"):
            check_published("1.10.0", assets("1.10.0", "b" * 64), [])

    def test_unpublished_main_version_cannot_be_reused_or_rolled_back(self):
        baseline = assets("1.16.3", "a" * 64)
        check_baseline("1.16.3", baseline, "1.16.3", baseline)
        with self.assertRaisesRegex(ValueError, "without a version bump"):
            check_baseline("1.16.3", assets("1.16.3", "b" * 64), "1.16.3", baseline)
        with self.assertRaisesRegex(ValueError, "older than main"):
            check_baseline("1.16.2", assets("1.16.2", "a" * 64), "1.16.3", baseline)
        check_baseline("1.16.4", assets("1.16.4", "b" * 64), "1.16.3", baseline)

    def test_real_packaging_ignores_tests_but_detects_distributed_files(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "source"
            source.mkdir()
            shutil.copytree("extension", source / "extension")
            (source / "tools").mkdir()
            shutil.copyfile("tools/package-extension.cjs", source / "tools/package-extension.cjs")
            for name in ("LICENSE.txt", "PROJECT-NOTICE.txt"):
                shutil.copyfile(name, source / name)

            def package(name):
                out = root / name
                out.mkdir()
                return build_zip(out, source=source)

            text, baseline = package("before")
            (source / "tools/session-example.test.cjs").write_text("// test change", encoding="utf-8")
            check_baseline(*package("tests"), text, baseline)
            script = source / "extension/session-content.js"
            script.write_bytes(script.read_bytes() + b"\n// distributed change\n")
            with self.assertRaisesRegex(ValueError, "without a version bump"):
                check_baseline(*package("changed"), text, baseline)
