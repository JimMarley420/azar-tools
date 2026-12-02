"""Render the two release channels into the bilingual static site."""
import argparse
from datetime import datetime
from html import escape
from pathlib import Path
import re
import shutil

from check_pr import github, pages
from release_candidate import release_architectures
from windows_distribution import (
    ARCHITECTURES, CHECKSUMS, LEGACY, compact_installer_assets, installer_assets, installer_name, manifest_assets,
)

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "website"
REPO = "https://github.com/JimMarley420/azar-tools"
SITE = "https://jimmarley420.github.io/azar-tools/"
TAG = re.compile(r"(extension-v|v)(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\Z")
DIGEST = re.compile(r"sha256:[0-9a-f]{64}\Z")


def channels(releases):
    result = {"windows": [], "extension": []}
    seen = set()
    for release in releases:
        tag = release["tag_name"]
        if not (tag.startswith("v") or tag.startswith("extension-v")):
            continue
        if release["draft"] or release["prerelease"]:
            continue
        match = TAG.fullmatch(tag)
        if not match:
            raise ValueError("Invalid stable release tag")
        prefix, *parts = match.groups()
        version = tuple(map(int, parts))
        kind = "windows" if prefix == "v" else "extension"
        if (tag in seen or max(version) > (65534 if kind == "windows" else 65535)
                or (kind == "windows" and version[0] < 2) or version == (0, 0, 0)):
            raise ValueError("Invalid or duplicate release version")
        seen.add(tag)
        result[kind].append((version, release))
    for kind, entries in result.items():
        entries.sort(key=lambda entry: entry[0], reverse=True)
        if not entries:
            raise ValueError("No stable " + kind + " release")
    return result


def link(url, label, css=None):
    style = f' class="{escape(css, quote=True)}"' if css else ""
    return f'<a{style} href="{escape(url, quote=True)}">{escape(label)}</a>'


def asset(release, name, maximum):
    expected = REPO + "/releases/download/" + release["tag_name"] + "/" + name
    matches = [item for item in release["assets"] if item["name"] == name]
    if len(matches) != 1:
        raise ValueError("Missing or duplicate release asset: " + name)
    item = matches[0]
    if (item["state"] != "uploaded" or item["browser_download_url"] != expected
            or type(item["size"]) is not int or not 0 < item["size"] <= maximum
            or not isinstance(item.get("digest"), str) or not DIGEST.fullmatch(item["digest"])):
        raise ValueError("Invalid release asset: " + name)
    return expected, item["size"]


def release_url(release):
    return REPO + "/releases/tag/" + release["tag_name"]


def date(release, fr):
    value = datetime.fromisoformat(release["published_at"].replace("Z", "+00:00"))
    return value.strftime("%d/%m/%Y" if fr else "%Y-%m-%d")


def download_package(kind, entry, architecture=LEGACY):
    version, release = entry
    number = ".".join(map(str, version))
    windows = kind == "windows"
    name = installer_name(number, architecture) if windows else f"AzarRemote-Extension-{number}.zip"
    url, size = asset(release, name, 512 * 1024 * 1024 if windows else 16 * 1024 * 1024)
    compact = windows and any(item["name"] == CHECKSUMS for item in release["assets"])
    checksum, _ = asset(release, CHECKSUMS if compact else name + ".sha256", 1024)
    return number, url, size, checksum


def download_size(size, windows, fr):
    amount = f"{size / 1_000_000:.1f}" if windows else f"{size / 1000:.0f}"
    if fr:
        amount = amount.replace(".", ",")
    unit = ("Mo" if fr else "MB") if windows else ("Ko" if fr else "KB")
    return f"{amount} {unit}"


def download_row(kind, package, fr):
    number, url, size, _ = package
    windows = kind == "windows"
    if windows:
        title = "Application Windows" if fr else "Windows app"
        role = "Invité · Rejoindre une session" if fr else "Guest · Join a session"
        platform = "Windows 10/11 · x64"
        action = "Télécharger x64" if fr else "Download x64"
    else:
        title = "Extension navigateur" if fr else "Browser extension"
        role = "Hôte · Héberger une session" if fr else "Host · Host a session"
        platform = "Chrome / Edge · ZIP"
        action = "Télécharger ZIP" if fr else "Download ZIP"
    return (f'<div class="package-row"><div class="package-info">'
            f'<p class="package-role">{role}</p><h2>{title}</h2>'
            f'<small>{platform} · v{number} · {download_size(size, windows, fr)}</small></div>'
            f'<a class="package-link" href="{escape(url, quote=True)}" '
            f'aria-label="{action} · {title}">{action}</a></div>')


def windows_downloads(entry, fr):
    number, release = entry
    names = [item["name"] for item in release["assets"]]
    suffixes = installer_assets(release["tag_name"][1:], [LEGACY])
    has_architecture_assets = any(("-Setup" in name and name not in suffixes) or
                                  name.startswith(("stable_", "preview_")) for name in names)
    compact = CHECKSUMS in names
    if compact and not has_architecture_assets:
        raise ValueError("Incomplete Windows download assets")
    if has_architecture_assets:
        layout = compact_installer_assets if compact else installer_assets
        expected = layout(".".join(map(str, number)), ARCHITECTURES)
        expected |= manifest_assets("stable", ARCHITECTURES) | manifest_assets("preview", ARCHITECTURES)
        if not expected <= set(names) or len(names) != len(set(names)) or any(
                "-Setup" in name and name not in expected for name in names):
            raise ValueError("Incomplete or unexpected Windows download assets")
    primary = download_package("windows", entry)
    rows = [] if compact else ['<li><span>x64</span>' + link(primary[3], "SHA-256", "checksum") + '</li>']
    if has_architecture_assets:
        labels = {
            "arm64": "ARM64 · Appareils Windows sur ARM" if fr else "ARM64 · ARM-based Windows devices",
            "x86": "x86 · Windows 32 bits" if fr else "x86 · 32-bit Windows",
        }
        for arch, label in labels.items():
            _, url, size, checksum = download_package("windows", entry, arch)
            rows.append(f'<li><div>{link(url, label)}<small>{download_size(size, True, fr)}</small></div>'
                        + ("" if compact else link(checksum, f"{arch.upper()} SHA-256", "checksum")) + '</li>')
    if compact:
        label = "Sommes SHA-256 (toutes les architectures)" if fr else "SHA-256 checksums (all architectures)"
        rows.append('<li>' + link(primary[3], label, "checksum") + '</li>')
    if has_architecture_assets:
        summary = "Autres architectures et SHA-256" if fr else "Other architectures and SHA-256"
    else:
        summary = "Vérifier le téléchargement" if fr else "Verify download"
    return (download_row("windows", primary, fr)
            + f'<details class="package-options"><summary>{summary}</summary>'
            + '<ul class="architecture-list">' + "".join(rows) + '</ul></details>')


def history(result, fr):
    columns = []
    for kind, entries in result.items():
        title = "Windows" if kind == "windows" else ("Extension navigateur" if fr else "Browser extension")
        articles = []
        for version, release in entries:
            number = ".".join(map(str, version))
            notes = re.sub(r"<!--.*?(?:-->|\Z)", "", release.get("body") or "", flags=re.S)
            notes = re.sub(r"(?m)^#{1,6}\s+", "", notes).strip()
            notes = notes[:12000]
            published = datetime.fromisoformat(release["published_at"].replace("Z", "+00:00")).date().isoformat()
            articles.append(f'<details class="release-entry"><summary><strong>v{number}</strong>'
                            f'<time datetime="{published}">{date(release, fr)}</time></summary>'
                            f'<div class="release-notes">{escape(notes)}</div>' +
                            link(release_url(release), "Version sur GitHub" if fr else "Release on GitHub") + '</details>')
        checksum = download_package(kind, entries[0])[3]
        checksum_label = ("SHA-256 de la version actuelle" if fr else "Current release SHA-256")
        recent = "".join(articles[:3])
        if len(articles) > 3:
            label = "Versions précédentes" if fr else "Earlier releases"
            recent += (f'<details class="archive"><summary>{label}</summary>'
                       + "".join(articles[3:]) + '</details>')
        checksum_link = link(checksum, checksum_label, "checksum") if kind == "extension" else ""
        columns.append(f'<div class="history-column"><h3>{title}</h3>' + recent + checksum_link + '</div>')
    return '<div class="history-grid">' + "".join(columns) + '</div>'


def substitute(html, key, value):
    pattern = re.compile(r"<!-- " + key + r" -->.*?<!-- /" + key + r" -->", re.S)
    html, count = pattern.subn(lambda _: value, html)
    if count != 1:
        raise ValueError("Expected one website placeholder: " + key)
    return html


def render(source, output, releases):
    result = channels(releases)
    if output.exists():
        raise ValueError("Website output already exists")
    # Resolve and validate all release metadata before creating output.
    rendered = {}
    for lang, relative in (("en", "index.html"), ("fr", "fr/index.html")):
        fr = lang == "fr"
        html = (source / relative).read_text(encoding="utf-8")
        for kind, entries in result.items():
            row = windows_downloads(entries[0], fr) if kind == "windows" else download_row(
                kind, download_package(kind, entries[0]), fr)
            html = substitute(html, kind.upper() + "_RELEASE", row)
        rendered[relative] = substitute(html, "RELEASE_HISTORY", history(result, fr))
    shutil.copytree(source, output)
    for relative, html in rendered.items():
        (output / relative).write_text(html, encoding="utf-8")
    (output / ".nojekyll").touch()
    (output / "robots.txt").write_text("User-agent: *\nAllow: /\nSitemap: " + SITE + "sitemap.xml\n", encoding="utf-8")
    entries = "".join(f'<url><loc>{url}</loc></url>' for url in (SITE, SITE + "fr/"))
    (output / "sitemap.xml").write_text('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' + entries + '</urlset>\n', encoding="utf-8")


def render_published(source, output):
    releases = list(pages("/releases", limit=20))
    _, latest_windows = channels(releases)["windows"][0]
    tag = latest_windows["tag_name"]
    target = github("/git/ref/tags/" + tag)["object"]
    if target["type"] != "commit" or not re.fullmatch(r"[0-9a-f]{40}", target["sha"]):
        raise ValueError("Windows download release must point to an immutable source commit")
    release_architectures(latest_windows, target["sha"])
    render(source, output, releases)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    render_published(SOURCE, args.output)
    print("Generated bilingual website:", args.output)


if __name__ == "__main__":
    main()
