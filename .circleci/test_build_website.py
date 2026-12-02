import copy
from pathlib import Path
import tempfile
import unittest

from build_website import SOURCE, REPO, channels, render
from check_website import Page, PAGES, WIKI, check_reference


def release(tag, *, draft=False, preview=False, notes="## Changes\n- Fixed a bug"):
    extension = tag.startswith("extension-v")
    version = tag.removeprefix("extension-v") if extension else tag[1:]
    name = f"AzarRemote-Extension-{version}.zip" if extension else f"AzarRemote-{version}-Setup.exe"
    def asset(filename, size):
        return {"name": filename, "size": size, "state": "uploaded", "digest": "sha256:" + "a" * 64,
                "browser_download_url": f"{REPO}/releases/download/{tag}/{filename}"}
    return {"tag_name": tag, "draft": draft, "prerelease": preview,
            "published_at": "2026-01-01T12:00:00Z", "body": notes,
            "assets": [asset(name, 1000), asset(name + ".sha256", 100)]}


class WebsiteTests(unittest.TestCase):
    def test_documentation_links_point_to_wiki(self):
        pages = {path: Page(path) for path in PAGES.values()}
        for language, target in (("en", WIKI), ("fr", WIKI + "/Accueil")):
            page = pages[PAGES[language]]
            self.assertIn(("a", target), page.references)
            check_reference(page, "a", target, pages)
            for invalid in (WIKI + "/Unknown", WIKI + "?redirect=elsewhere",
                            REPO + "/blob/main/docs/development.md",
                            "https://example.com/wiki"):
                with self.subTest(language=language, reference=invalid), self.assertRaises(ValueError):
                    check_reference(page, "a", invalid, pages)

    def test_independent_numeric_stable_versions(self):
        entries = [release("v2.9.0"), release("v2.10.0"), release("v99.0.0", preview=True),
                   release("extension-v1.9.0"), release("extension-v1.10.0"), release("extension-v9.0.0", draft=True)]
        result = channels(entries)
        self.assertEqual(result["windows"][0][1]["tag_name"], "v2.10.0")
        self.assertEqual(result["extension"][0][1]["tag_name"], "extension-v1.10.0")
        with self.assertRaises(ValueError):
            channels(entries + [release("v2.10.0")])
        with self.assertRaises(ValueError):
            channels([release("v2.0.0")])

    def test_bilingual_build_uses_exact_assets_and_escapes_notes(self):
        entries = [release("v2.3.0", notes="## Changes\n<script>alert(1)</script>\n<!-- secret receipt -->"),
                   release("extension-v1.16.0")]
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp) / "site"
            render(SOURCE, output, entries)
            for relative in ("index.html", "fr/index.html"):
                html = (output / relative).read_text(encoding="utf-8")
                page = Page(output / relative)
                for entry in entries:
                    package, checksum = entry["assets"]
                    self.assertEqual(page.references.count(("a", package["browser_download_url"])), 1)
                    self.assertEqual(page.references.count(("a", checksum["browser_download_url"])), 1)
                    self.assertIn(("a", REPO + "/releases/tag/" + entry["tag_name"]), page.references)
                primary, options = html.split('<details class="package-options">', 1)
                options = options.split("</details>", 1)[0]
                self.assertIn(entries[0]["assets"][0]["browser_download_url"], primary)
                self.assertIn(entries[0]["assets"][1]["browser_download_url"], options)
                self.assertNotIn("ARM64", options)
                self.assertNotIn("x86", options)
                self.assertIn("&lt;script&gt;alert(1)&lt;/script&gt;", html)
                self.assertNotIn("<script>alert(1)</script>", html)
                self.assertNotIn("secret receipt", html)
                self.assertNotIn("<!-- WINDOWS_RELEASE -->", html)
            self.assertTrue((output / ".nojekyll").is_file())
            self.assertIn("/azar-tools/fr/", (output / "sitemap.xml").read_text())

    def test_compact_windows_downloads_link_single_checksum(self):
        windows = release("v2.5.0")
        extension = release("extension-v1.16.0")
        windows["assets"].pop()
        def asset(name):
            return {"name": name, "state": "uploaded", "digest": "sha256:" + "a" * 64,
                    "size": 100, "browser_download_url": f"{REPO}/releases/download/v2.5.0/{name}"}
        for suffix in ("", "_x86", "_arm64"):
            if suffix:
                windows["assets"].append(asset(f"AzarRemote-2.5.0-Setup{suffix}.exe"))
            windows["assets"].extend((asset(f"stable{suffix}.json"), asset(f"preview{suffix}.json")))
        windows["assets"].append(asset("SHA256SUMS.txt"))
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            render(SOURCE, root / "site", [windows, extension])
            for relative in ("index.html", "fr/index.html"):
                refs = Page(root / "site" / relative).references
                for item in windows["assets"]:
                    if item["name"].endswith(".exe") or item["name"] == "SHA256SUMS.txt":
                        self.assertEqual(refs.count(("a", item["browser_download_url"])), 1)
                self.assertFalse(any("Setup.exe.sha256" in href for _, href in refs))
            windows["assets"].pop()
            with self.assertRaises(ValueError):
                render(SOURCE, root / "partial", [windows, extension])

    def test_release_history_retains_archived_versions_in_both_languages(self):
        entries = [release(f"v2.{minor}.0") for minor in range(5)]
        entries += [release("extension-v1.0.0"), release("v2.9.0", draft=True)]
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp) / "site"
            render(SOURCE, output, entries)
            for relative in ("index.html", "fr/index.html"):
                page = Page(output / relative)
                releases = [href for tag, href in page.references
                            if tag == "a" and href.startswith(REPO + "/releases/tag/")]
                expected = [f"v2.{minor}.0" for minor in reversed(range(5))]
                expected.append("extension-v1.0.0")
                self.assertEqual(releases, [REPO + "/releases/tag/" + tag for tag in expected])

    def test_invalid_latest_asset_fails_without_falling_back(self):
        entries = [release("v2.3.0"), release("v2.2.0"), release("extension-v1.16.0")]
        for mutation in ("url", "missing", "duplicate", "digest"):
            changed = copy.deepcopy(entries)
            assets = changed[0]["assets"]
            if mutation == "url":
                assets[0]["browser_download_url"] = "https://evil.example/setup.exe"
            elif mutation == "missing":
                assets.pop()
            elif mutation == "duplicate":
                assets.append(assets[0])
            else:
                assets[0]["digest"] = None
            with self.subTest(mutation=mutation), tempfile.TemporaryDirectory() as temp:
                output = Path(temp) / "site"
                with self.assertRaises(ValueError):
                    render(SOURCE, output, changed)
                self.assertFalse(output.exists())

    def test_bilingual_windows_downloads_expose_only_validated_packages(self):
        windows = release("v2.5.0")
        extension = release("extension-v1.16.0")
        for suffix, size in (("", 1), ("_x86", 31_000_000), ("_arm64", 43_000_000)):
            names = [f"stable{suffix}.json", f"preview{suffix}.json"]
            if suffix:
                name = f"AzarRemote-2.5.0-Setup{suffix}.exe"
                names.extend([name, name + ".sha256"])
            for name in names:
                windows["assets"].append({"name": name, "state": "uploaded", "digest": "sha256:" + "a" * 64,
                    "size": size if name.endswith(".exe") else 25,
                    "browser_download_url": f"{REPO}/releases/download/v2.5.0/{name}"})
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            render(SOURCE, root / "site", [windows, extension])
            for path, size, label in (("index.html", "43.0 MB", "ARM-based Windows devices"),
                                      ("fr/index.html", "43,0 Mo", "Appareils Windows sur ARM")):
                page = root / "site" / path
                markup = page.read_text(encoding="utf-8")
                refs = Page(page).references
                downloads = markup.split('<div class="downloads" id="downloads">', 1)[1].split('<a class="text-link install"', 1)[0]
                primary, options = downloads.split('<details class="package-options">', 1)
                options = options.split("</details>", 1)[0]
                self.assertNotIn(" hidden", downloads)
                self.assertNotIn("<select", downloads)
                self.assertIn(windows["assets"][0]["browser_download_url"], primary)
                self.assertNotIn(windows["assets"][1]["browser_download_url"], primary)
                self.assertIn(windows["assets"][1]["browser_download_url"], options)
                for item in windows["assets"]:
                    if "_x86.exe" in item["name"] or "_arm64.exe" in item["name"]:
                        self.assertNotIn(item["browser_download_url"], primary)
                        self.assertIn(item["browser_download_url"], options)
                self.assertIn(label, markup)
                self.assertIn(size, markup)
                for item in windows["assets"]:
                    if ".exe" in item["name"]:
                        self.assertEqual(refs.count(("a", item["browser_download_url"])), 1)
            windows["assets"].pop()
            with self.assertRaisesRegex(ValueError, "Incomplete"):
                render(SOURCE, root / "partial", [windows, extension])


if __name__ == "__main__":
    unittest.main()
