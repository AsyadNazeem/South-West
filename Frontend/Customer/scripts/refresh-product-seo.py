#!/usr/bin/env python3

from pathlib import Path
from html.parser import HTMLParser
from urllib.parse import urlparse
import xml.etree.ElementTree as ET
import argparse
import tempfile
import os
import re

parser = argparse.ArgumentParser()
parser.add_argument("--stage", required=True, type=Path)
parser.add_argument("--live", required=True, type=Path)
parser.add_argument("--publish", action="store_true")
args = parser.parse_args()

stage = args.stage.resolve()
live = args.live.resolve()
source = stage / "product"
destination = live / "product"

SITE = "https://southwest.lk"

pattern = re.compile(
    r"[A-Za-z0-9-]+-"
    r"[a-fA-F0-9]{8}-"
    r"[a-fA-F0-9]{4}-"
    r"[a-fA-F0-9]{4}-"
    r"[a-fA-F0-9]{4}-"
    r"[a-fA-F0-9]{12}\.html"
)

def require(condition, message):
    if not condition:
        raise RuntimeError(message)

class Metadata(HTMLParser):
    def __init__(self):
        super().__init__()
        self.meta = {}
        self.canonical = []
        self.assets = []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)

        if tag == "meta":
            key = attrs.get("property") or attrs.get("name")
            if key:
                self.meta[key] = attrs.get("content", "")

        if tag == "link" and attrs.get("rel") == "canonical":
            self.canonical.append(attrs.get("href"))

        for key in ("src", "href"):
            value = attrs.get(key, "")
            if value.startswith("/assets/"):
                self.assets.append(value)

require(source.is_dir(), "Generated product directory missing")
require(destination.is_dir(), "Live product directory missing")
require(not destination.is_symlink(), "Unsafe destination")
require(stage != live, "Stage must not be the live directory")

shell = (stage / "index.html").read_bytes()

def check_shell():
    require(
        shell == (live / "app-shell.html").read_bytes(),
        "Live frontend changed during generation"
    )

check_shell()

pages = sorted(source.glob("*.html"))
require(bool(pages), "No generated product pages")

sitemap = ET.parse(stage / "sitemap.xml")

expected = {
    urlparse(element.text).path
    for element in sitemap.findall(".//{*}loc")
    if element.text
    and urlparse(element.text).path.startswith("/product/")
}

actual = {"/product/" + page.stem for page in pages}

require(expected == actual, "Sitemap and generated pages differ")

new = []
changed = []
unchanged = 0

for page in pages:
    require(pattern.fullmatch(page.name), "Invalid product filename")
    require(not page.is_symlink(), "Unsafe generated file")

    content = page.read_bytes()
    metadata = Metadata()
    metadata.feed(content.decode("utf-8"))

    url = SITE + "/product/" + page.stem

    require(metadata.canonical == [url], f"Invalid canonical: {page.name}")
    require(metadata.meta.get("og:url") == url, f"Invalid og:url: {page.name}")
    require(metadata.meta.get("og:type") == "product", f"Invalid type: {page.name}")

    for key in (
        "og:title", "og:description", "og:image",
        "twitter:title", "twitter:description", "twitter:image"
    ):
        require(metadata.meta.get(key), f"Missing {key}: {page.name}")

    require(bool(metadata.assets), f"No frontend assets: {page.name}")

    for asset in metadata.assets:
        require(
            (live / asset.lstrip("/")).is_file(),
            f"Missing frontend asset: {asset}"
        )

    target = destination / page.name
    require(not target.is_symlink(), f"Unsafe target: {target}")

    if not target.exists():
        new.append((target, content))
    elif target.read_bytes() != content:
        changed.append((target, content))
    else:
        unchanged += 1

print("Validated pages:", len(pages))
print("New pages:", len(new))
print("Changed pages:", len(changed))
print("Unchanged pages:", unchanged)

if not args.publish:
    print("DRY RUN: No live files modified.")
    raise SystemExit(0)

check_shell()

for target, content in new + changed:
    check_shell()

    fd, temporary = tempfile.mkstemp(
        prefix=".seo-",
        suffix=".tmp",
        dir=destination
    )

    try:
        with os.fdopen(fd, "wb") as output:
            output.write(content)
            output.flush()
            os.fsync(output.fileno())

        os.chmod(temporary, 0o644)
        os.replace(temporary, target)

    finally:
        Path(temporary).unlink(missing_ok=True)

print("Published new pages:", len(new))
print("Published updated pages:", len(changed))
print("Existing unchanged pages preserved:", unchanged)
print("Product SEO refresh complete.")
