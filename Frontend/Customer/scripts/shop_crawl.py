"""Audit static Shop discovery by following HTML anchors. The sitemap is never read."""
from collections import Counter, deque
from html.parser import HTMLParser
from pathlib import Path
import argparse
import json
import re

ORIGIN = "https://southwest.lk"
PAGE = re.compile(r"/shop/page/([1-9][0-9]{0,3})")
HOME_COLLECTION = re.compile(r"/(category|brand)/([a-z0-9]+(?:-[a-z0-9]+)*)")
HOME_PAGES = {"/categories", "/brands", "/offers", "/shipping", "/returns"}
LISTING_FILE = re.compile(r"shop-page-([1-9][0-9]{0,3})\.html")


def listing_file(name):
    match = LISTING_FILE.fullmatch(name)
    return name == "shop.html" or bool(match and 2 <= int(match[1]) <= 5000)


class Links(HTMLParser):
    def __init__(self, html):
        super().__init__()
        self.hrefs = []
        self.page_links = []
        self.canonicals = []
        self.robots = []
        self.headings = 0
        self.feed(html)

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == "a":
            self.page_links.append((a.get("href"), a.get("rel"), a.get("aria-label"), a.get("aria-current")))
            self.hrefs.append(a.get("href", ""))
        if tag == "link" and a.get("rel") == "canonical":
            self.canonicals.append(a.get("href"))
        if tag == "meta" and a.get("name") == "robots":
            self.robots.append(a.get("content", "").lower())
        if tag == "h1":
            self.headings += 1


def audit(root, expected, start="/"):
    root = Path(root)
    queue = deque([(start, 0)])
    visited, pages, broken, metadata = set(), {}, set(), set()
    pagination = {}
    counts = Counter()
    max_depth = 0
    while queue:
        path, depth = queue.popleft()
        if path in visited:
            continue
        visited.add(path)
        match = PAGE.fullmatch(path)
        filename = "shop-page-" + match[1] + ".html" if match else {"/": "index.html", "/shop": "shop.html"}[path]
        file = root / filename
        if not file.is_file() or file.is_symlink():
            broken.add(path)
            continue
        links = Links(file.read_text())
        if path != "/":
            if links.canonicals != [ORIGIN + path] or links.robots != ["index, follow"] or links.headings != 1:
                metadata.add(path)
            pagination[path] = [a for a in links.page_links if a[0] == "/shop" or PAGE.fullmatch(a[0] or "")]
            pages[path] = [href for href in links.hrefs if href.startswith("/product/")]
        for href in links.hrefs:
            if href.startswith("/product/"):
                if path != "/":
                    counts[href] += 1
                max_depth = max(max_depth, depth + 1)
                if href not in expected:
                    broken.add(href)
                elif not (root / (href[1:] + ".html")).is_file():
                    broken.add(href)
                elif Links((root / (href[1:] + ".html")).read_text()).canonicals != [ORIGIN + href]:
                    metadata.add(href)
            elif href == "/shop" or PAGE.fullmatch(href):
                queue.append((href, depth + 1))
            elif path == "/" and (href in HOME_PAGES or HOME_COLLECTION.fullmatch(href)):
                collection = HOME_COLLECTION.fullmatch(href)
                target = root / (f"landing-{collection[1]}-{collection[2]}--1.html" if collection else href[1:] + ".html")
                if not target.is_file() or target.is_symlink():
                    broken.add(href)
                else:
                    landing = Links(target.read_text())
                    if landing.canonicals != [ORIGIN + href] or landing.robots != ["index, follow"]:
                        metadata.add(href)
            elif href != "/":
                broken.add(href)
    ordered = sorted(expected, key=lambda p: p[-36:].lower())
    page_count = max(1, (len(ordered)+19)//20)
    wanted = {("/shop" if i == 0 else "/shop/page/" + str(i+1)): ordered[20*i:20*i+20] for i in range(page_count)}
    files = {p.name for p in root.glob("shop-page-*.html")}
    expected_files = {"shop-page-"+str(n)+".html" for n in range(2, page_count+1)}
    sequence = list(wanted)
    numbers = {path: i for i, path in enumerate(sequence, 1)}
    invalid_pagination = []
    for i, path in enumerate(sequence):
        anchors = pagination.get(path, [])
        neighbours = [(href, rel) for href, rel, _, _ in anchors if rel]
        expected_neighbours = [(sequence[i-1], "prev")] if i else []
        if i+1 < page_count:
            expected_neighbours.append((sequence[i+1], "next"))
        numbered = [(href, label, current) for href, rel, label, current in anchors if not rel]
        targets = [href for href, _, _ in numbered]
        if (neighbours != expected_neighbours or len(set(targets)) != len(targets)
                or path not in targets or (page_count <= 25 and targets != sequence)
                or any(href not in wanted or label != "Page " + str(numbers[href])
                       or current != ("page" if href == path else None) for href, label, current in numbered)):
            invalid_pagination.append(path)
    missing = sorted(expected-counts.keys())
    return dict(products=len(expected), discovered=len(expected & counts.keys()), missing=missing,
                duplicates=sorted(k for k,v in counts.items() if v>1), pages=len(pages), broken=sorted(broken),
                invalid_pagination=invalid_pagination, mismatches=sorted(metadata), unexpected_files=sorted(files ^ expected_files),
                ordered_pages_match=pages == wanted, maximum_depth=max_depth,
                coverage=100 if not expected else round(100*(len(expected)-len(missing))/len(expected),2))


def valid(result):
    return result["maximum_depth"] <= (3 if result["pages"] <= 25 else 4) and result["ordered_pages_match"] and not any(result[key] for key in
        ("missing", "duplicates", "broken", "invalid_pagination", "mismatches", "unexpected_files"))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dist", type=Path)
    parser.add_argument("--catalog", type=Path, help="Independent JSON array of verified canonical product paths")
    args = parser.parse_args()
    expected = set(json.loads(args.catalog.read_text())) if args.catalog else {"/product/"+p.stem for p in (args.dist/"product").glob("*.html")}
    result = audit(args.dist, expected)
    print(json.dumps(result, indent=2))
    raise SystemExit(0 if valid(result) else 1)
