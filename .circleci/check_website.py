"""Validate the static site using the Python standard library."""
from html.parser import HTMLParser
from pathlib import Path
import re
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parents[1]
SITE = ROOT / "website"
PAGES = {"en": SITE / "index.html", "fr": SITE / "fr/index.html"}
REPOSITORY = "https://github.com/JimMarley420/azar-tools"
REPO_BLOB = REPOSITORY + "/blob/main/"
WIKI = REPOSITORY + "/wiki"
PUBLIC_SITE = "https://jimmarley420.github.io/azar-tools/"
AZAR_SITE = "https://azarlive.com/"


class Page(HTMLParser):
    def __init__(self, path):
        super().__init__(convert_charrefs=True)
        self.path = path
        self.ids = set()
        self.references = []
        self.alternates = []
        self.canonicals = []
        self.search_alternates = []
        self.language = None
        self.feed(path.read_text(encoding="utf-8"))
        self.close()

    def handle_starttag(self, tag, attributes):
        attrs = dict(attributes)
        if tag == "html":
            self.language = attrs.get("lang")
        if "id" in attrs:
            if attrs["id"] in self.ids:
                raise ValueError(f"{self.path}: duplicate id {attrs['id']}")
            self.ids.add(attrs["id"])
        for property_name in ("href", "src"):
            if property_name in attrs:
                self.references.append((tag, attrs[property_name]))
        if tag == "link" and attrs.get("rel") == "canonical":
            self.canonicals.append(attrs.get("href"))
        if tag == "link" and attrs.get("rel") == "alternate":
            self.search_alternates.append((attrs.get("hreflang"), attrs.get("href")))
        if tag == "a" and attrs.get("hreflang"):
            self.alternates.append((attrs["hreflang"], attrs.get("href")))


def check_reference(page, tag, reference, pages):
    if not reference:
        raise ValueError("empty link or asset reference")
    url = urlsplit(reference)
    fragment = unquote(url.fragment)
    if tag == "link" and reference in (PUBLIC_SITE, PUBLIC_SITE + "fr/"):
        return
    if reference in (REPOSITORY, REPOSITORY + "/releases", REPOSITORY + "/releases/latest",
                     WIKI, WIKI + "/Accueil", WIKI + "/Installation", WIKI + "/Installation-FR",
                     WIKI + "/Sessions", WIKI + "/Sessions-FR", WIKI + "/Updates", WIKI + "/Mises-a-jour-FR", AZAR_SITE) and tag == "a":
        return
    if reference.startswith(REPO_BLOB) and tag == "a":
        path = (ROOT / unquote(url.path.split("/blob/main/", 1)[1])).resolve()
        if not path.is_relative_to(ROOT) or not path.is_file():
            raise ValueError(f"missing repository document {reference}")
        if fragment:
            headings = re.findall(r"^#{1,6} (.+)$", path.read_text(encoding="utf-8"), re.MULTILINE)
            anchors = {re.sub(r"[^\w -]", "", heading.lower()).replace(" ", "-") for heading in headings}
            if fragment not in anchors:
                raise ValueError(f"missing document anchor {reference}")
        return
    if url.scheme or url.netloc or url.path.startswith("/"):
        raise ValueError(f"unexpected external or absolute reference {reference}")
    path = (page.path.parent / unquote(url.path)).resolve() if url.path else page.path
    if not path.is_relative_to(SITE) or not path.is_file():
        raise ValueError(f"missing site asset or page {reference}")
    if fragment and (path not in pages or fragment not in pages[path].ids):
        raise ValueError(f"missing page anchor {reference}")


def main():
    pages = {path: Page(path) for path in PAGES.values()}
    for language, path in PAGES.items():
        page = pages[path]
        if page.language != language:
            raise ValueError(f"{path}: expected lang={language}")
        expected_url = PUBLIC_SITE + ("fr/" if language == "fr" else "")
        if page.canonicals != [expected_url]:
            raise ValueError(f"{path}: incorrect canonical URL")
        expected_alternates = [("en", PUBLIC_SITE), ("fr", PUBLIC_SITE + "fr/"), ("x-default", PUBLIC_SITE)]
        if sorted(page.search_alternates) != sorted(expected_alternates):
            raise ValueError(f"{path}: incorrect search language alternatives")
        other = "fr" if language == "en" else "en"
        if len(page.alternates) != 1:
            raise ValueError(f"{path}: expected one language switch link")
        lang, href = page.alternates[0]
        if not href or lang != other or (path.parent / href).resolve() != PAGES[other]:
            raise ValueError(f"{path}: language switch must link to {other}")
        if ("a", AZAR_SITE) not in page.references:
            raise ValueError(f"{path}: missing Azar web link")
        for tag, reference in page.references:
            try:
                check_reference(page, tag, reference, pages)
            except ValueError as error:
                raise ValueError(f"{path.relative_to(ROOT)}: {error}") from error
    if (SITE / "assets/logo.png").read_bytes() != (ROOT / "extension/icons/icon128.png").read_bytes():
        raise ValueError("Website logo differs from the extension product icon.")
    print("Validated both landing pages, navigation links and the product logo.")


if __name__ == "__main__":
    main()
