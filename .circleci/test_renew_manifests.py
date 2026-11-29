import copy
import unittest
from unittest.mock import patch
from renew_manifests import ManifestRenewal, active_releases, same_artifact
from release_candidate import ledger_manifest

SHA = "a" * 40
TAGS = {(2, 2, 0): SHA}
OLD = {"version": "2.2.0", "source": SHA, "policy": "recommended",
       "minimum_supported_version": "2.1.0", "size": 7, "sha256": "b" * 64,
       "channel": "stable", "product": "AzarRemote-win-x64", "schema": 2, "expires": 100}
NEW = {**OLD, "expires": 200}


def asset(id, name):
    return {"id": id, "name": name, "state": "uploaded", "size": 100,
            "digest": "sha256:" + "c" * 64}


def release(*assets, tag="v2.2.0", preview=False):
    return {"id": 9, "tag_name": tag, "draft": False, "prerelease": preview,
            "assets": list(assets)}


class RenewalTests(unittest.TestCase):
    def test_selects_only_active_channels(self):
        releases = [release(tag="v2.1.0"), release(), release(tag="v2.3.0", preview=True)]
        tags = {**TAGS, (2, 1, 0): SHA, (2, 3, 0): SHA}
        self.assertEqual([(r["tag_name"], c) for r, _, c in active_releases(releases, tags)],
                         [("v2.2.0", "stable"), ("v2.3.0", "preview")])
        self.assertEqual(len(active_releases([releases[2], release(tag="v2.4.0")],
                         {(2, 3, 0): SHA, (2, 4, 0): SHA})), 1)
        with self.assertRaises(ValueError):
            active_releases(releases, TAGS)
        self.assertEqual(active_releases([], {}), [])

    def exercise(self, entries, expected, *, failure=None, signed=None):
        original_entries = copy.deepcopy(entries)
        remote = release(asset(100, "AzarRemote-2.2.0-Setup.exe"), *copy.deepcopy(entries))
        writes = []
        identity = signed or {1: OLD, 2: NEW}
        def request(url, method="GET", payload=None):
            if method == "GET":
                return copy.deepcopy(remote)
            number = int(url.rsplit("/", 1)[1])
            item = next(a for a in remote["assets"] if a["id"] == number)
            writes.append((method, number, payload))
            if failure and len(writes) == failure:
                raise OSError("interrupted")
            if method == "PATCH":
                self.assertFalse(any(a["name"] == payload["name"] for a in remote["assets"]))
                item["name"] = payload["name"]
                return copy.deepcopy(item)
            if method == "DELETE":
                remote["assets"].remove(item)
                return None
            raise AssertionError(method)
        with patch("renew_manifests.request", side_effect=request), \
             patch("renew_manifests.require_release_repo"), \
             patch("renew_manifests.tag_versions", return_value=TAGS), \
             patch("renew_manifests.verified_release", side_effect=lambda *a, asset, **k: identity[asset["id"]]):
            renewal = ManifestRenewal(copy.deepcopy(remote), (2, 2, 0), "stable", TAGS)
            if failure:
                with self.assertRaises(OSError):
                    renewal.recover()
                self.assertEqual(ledger_manifest(remote, "stable")["id"], 2 if failure == 3 else 1)
                # A new invocation must not inherit the simulated network fault.
                failure = None
                renewal = ManifestRenewal(copy.deepcopy(remote), (2, 2, 0), "stable", TAGS)
                writes.clear()
            renewal.recover()
        self.assertEqual(entries, original_entries, "Test fixtures must not be mutated")
        self.assertEqual(writes, expected)
        self.assertEqual([a["name"] for a in remote["assets"]].count("stable.json"), 1)
        self.assertEqual({a["name"] for a in remote["assets"]},
                         {"AzarRemote-2.2.0-Setup.exe", "stable.json"})

    def test_swap_and_recover_after_each_rename(self):
        swap = [("PATCH", 1, {"name": "stable-previous.json"}),
                ("PATCH", 2, {"name": "stable.json"}), ("DELETE", 1, None)]
        entries = [asset(1, "stable.json"), asset(2, "stable-renewal.json")]
        self.exercise(entries, swap)
        self.exercise([asset(1, "stable-previous.json"), asset(2, "stable-renewal.json")], swap[1:])
        self.exercise([asset(1, "stable-previous.json"), asset(2, "stable.json")], swap[2:])
        self.exercise([asset(1, "stable-previous.json")], [("PATCH", 1, {"name": "stable.json"})])
        for failure in (1, 2, 3):
            with self.subTest(interrupted_write=failure):
                self.exercise(entries, swap[failure - 1:], failure=failure)

    def test_incomplete_upload_is_removed_without_touching_original(self):
        starter = {**asset(2, "stable-renewal.json"), "state": "starter", "size": 0, "digest": None}
        self.exercise([asset(1, "stable.json"), starter], [("DELETE", 2, None)])

    def test_different_policy_or_installer_never_replaces_original(self):
        for field, value in (("sha256", "d" * 64), ("minimum_supported_version", "2.0.0"),
                             ("policy", "optional"), ("source", "e" * 40)):
            with self.subTest(field=field), self.assertRaises(ValueError):
                same_artifact(OLD, {**NEW, field: value})
        r = release(asset(1, "stable.json"), asset(2, "stable-renewal.json"))
        for candidate in ({**NEW, "policy": "optional"}, OLD):
            with patch("renew_manifests.verified_release", side_effect=[OLD, candidate]), \
                 patch("renew_manifests.request") as request:
                with self.assertRaises(ValueError):
                    ManifestRenewal(r, (2, 2, 0), "stable", TAGS).recover()
                request.assert_not_called()

    def test_fresh_manifest_is_not_downloaded_or_replaced(self):
        r = release(asset(1, "stable.json"))
        with patch("renew_manifests.verified_release", return_value={**OLD, "expires": 200000}), \
             patch("renew_manifests.time.time", return_value=100), \
             patch("renew_manifests.download_installer") as download, patch("renew_manifests.request") as request:
            ManifestRenewal(r, (2, 2, 0), "stable", TAGS).renew()
            download.assert_not_called()
            request.assert_not_called()

    def test_architecture_renewal_uses_distinct_names_and_verified_product(self):
        arm = asset(1, "stable_arm64.json")
        r = release(asset(100, "AzarRemote-2.2.0-Setup_arm64.exe"), arm)
        with patch("renew_manifests.verified_release", return_value={**OLD, "expires": 200000}) as verify, \
             patch("renew_manifests.time.time", return_value=100):
            renewal = ManifestRenewal(r, (2, 2, 0), "stable", TAGS, "arm64")
            self.assertEqual((renewal.canonical, renewal.stage, renewal.backup),
                             ("stable_arm64.json", "stable_arm64-renewal.json", "stable_arm64-previous.json"))
            renewal.renew()
            verify.assert_called_once_with(r, (2, 2, 0), TAGS, "stable", asset=arm, architecture="arm64")


if __name__ == "__main__":
    unittest.main()
