"""Render the two release channels into the bilingual static site."""
import argparse
from datetime import datetime
from html import escape
from pathlib import Path
import re
import shutil

from check_pr import pages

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


def download_package(kind, entry):
    version, release = entry
    number = ".".join(map(str, version))
    windows = kind == "windows"
    name = f"AzarRemote-{number}-Setup.exe" if windows else f"AzarRemote-Extension-{number}.zip"
    url, size = asset(release, name, 512 * 1024 * 1024 if windows else 16 * 1024 * 1024)
    checksum, _ = asset(release, name + ".sha256", 1024)
    return number, url, size, checksum


def hero_download(kind, package, fr):
    number, url, _, _ = package
    windows = kind == "windows"
    if fr:
        title = "Télécharger pour Windows" if windows else "Télécharger l’extension"
        role = "Rejoindre une session" if windows else "Héberger une session"
    else:
        title = "Download for Windows" if windows else "Download extension"
        role = "Join a session" if windows else "Host a session"
    format_label = "EXE · x64" if windows else "ZIP"
    css = "button primary" if windows else "button"
    return (f'<a class="{css}" href="{escape(url, quote=True)}">'
            f'<span>{title}</span><small>{role}</small>'
            f'<small class="download-version">{number} · {format_label}</small></a>')


def download_card(kind, entry, package, fr):
    _, release = entry
    number, url, size, checksum = package
    windows = kind == "windows"
    title = ("Application Windows" if windows else "Extension navigateur") if fr else ("Windows application" if windows else "Browser extension")
    role = ("Invité" if windows else "Hôte") if fr else ("Guest" if windows else "Host")
    platform = "Windows 10 / 11 · x64 · EXE" if windows else "Manifest V3 · ZIP"
    amount = f"{size / 1_000_000:.1f}" if windows else f"{size / 1000:.0f}"
    unit = ("Mo" if windows else "Ko") if fr else ("MB" if windows else "KB")
    if fr:
        amount = amount.replace(".", ",")
    button = link(url, ("Télécharger l’installeur" if windows else "Télécharger le ZIP") if fr else ("Download installer" if windows else "Download ZIP"), "button primary" if windows else "button")
    return (f'<article class="download-card"><p class="eyebrow">{role}</p><h3>{title}</h3>'
            f'<p class="version">Version {number} · {date(release, fr)}</p><p>{platform} · {amount} {unit}</p>{button}'
            '<div class="download-links">' + link(checksum, "SHA-256") + link(release_url(release), "Notes de version" if fr else "Release notes") + '</div></article>')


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
            articles.append(f'<article class="release-entry"><div class="release-head"><strong>{number}</strong>'
                            f'<time datetime="{published}">{date(release, fr)}</time></div>'
                            f'<div class="release-notes">{escape(notes)}</div>' +
                            link(release_url(release), "Version sur GitHub" if fr else "Release on GitHub") + '</article>')
        columns.append(f'<div class="history-column"><h3>{title}</h3>' + "".join(articles) + '</div>')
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
            package = download_package(kind, entries[0])
            html = substitute(html, kind.upper() + "_ACTION", hero_download(kind, package, fr))
            html = substitute(html, kind.upper() + "_RELEASE", download_card(kind, entries[0], package, fr))
        rendered[relative] = substitute(html, "RELEASE_HISTORY", history(result, fr))
    shutil.copytree(source, output)
    for relative, html in rendered.items():
        (output / relative).write_text(html, encoding="utf-8")
    (output / ".nojekyll").touch()
    (output / "robots.txt").write_text("User-agent: *\nAllow: /\nSitemap: " + SITE + "sitemap.xml\n", encoding="utf-8")
    entries = "".join(f'<url><loc>{url}</loc></url>' for url in (SITE, SITE + "fr/"))
    (output / "sitemap.xml").write_text('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' + entries + '</urlset>\n', encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    render(SOURCE, args.output, list(pages("/releases", limit=20)))
    print("Generated bilingual website:", args.output)


if __name__ == "__main__":
    main()
