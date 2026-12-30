"""Compare a proposed Shop catalog with independently held publication state."""
import json
import xml.etree.ElementTree as ET
from pathlib import Path
from urllib.parse import urlsplit

from shop_crawl import Links, listing_file


def check_catalog_replacement(live, proposed, reviewed_catalog=None):
    previous = set()
    sitemap = live / "sitemap.xml"
    if sitemap.is_file():
        for node in ET.parse(sitemap).findall(".//{*}loc"):
            path = urlsplit(node.text or "").path
            if path.startswith("/product/"):
                previous.add(path)

    for listing in [live / "shop.html", *live.glob("shop-page-*.html")]:
        if listing.is_symlink():
            raise ValueError("Unexpected live listing symlink")
        if listing.is_file() and listing_file(listing.name):
            previous.update(href for href in Links(listing.read_text()).hrefs if href.startswith("/product/"))

    missing = previous - proposed
    if reviewed_catalog is not None:
        approved = json.loads(Path(reviewed_catalog).read_text())
        if not isinstance(approved, list) or len(approved) != len(proposed) or set(approved) != proposed:
            raise ValueError("Independently reviewed catalog differs from proposed catalog")
    elif missing:
        raise ValueError("Catalog omits previously published products. Verify removals and supply "
                         "--reviewed-catalog before publication: " + ", ".join(sorted(missing)))
