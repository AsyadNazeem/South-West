#!/usr/bin/env python3

import argparse
import hashlib
import json
import re
import time
import urllib.robotparser
import xml.etree.ElementTree as ET

from datetime import datetime, timezone
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import (
    Request,
    build_opener,
    HTTPRedirectHandler
)

HOST = "www.ldnio.com"
BASE = "https://" + HOST
USER_AGENT = "SouthWest-Catalogue-Research/1.0"
MAX_BYTES = 4 * 1024 * 1024
REQUEST_DELAY = 1.5


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        raise ValueError("Redirect refused")


OPENER = build_opener(NoRedirect())


def trusted_url(url):
    try:
        parsed = urlsplit(url)

        return (
            parsed.scheme == "https"
            and parsed.netloc == HOST
            and not parsed.query
            and not parsed.fragment
        )
    except ValueError:
        return False


def product_url(url):
    return (
        trusted_url(url)
        and re.fullmatch(
            r"/product/[a-zA-Z0-9-]+\.html",
            urlsplit(url).path
        ) is not None
    )


def fetch(url):
    if not trusted_url(url):
        raise ValueError("Untrusted URL")

    time.sleep(REQUEST_DELAY)

    request = Request(url, headers={
        "User-Agent": USER_AGENT,
        "Accept": "text/html,application/xml,text/plain"
    })

    with OPENER.open(request, timeout=20) as response:
        if response.status != 200:
            raise ValueError("Unexpected HTTP status")

        if response.geturl() != url:
            raise ValueError("Unexpected final URL")

        raw = response.read(MAX_BYTES + 1)

        if len(raw) > MAX_BYTES:
            raise ValueError("Response too large")

        return raw


def load_robots():
    raw = fetch(BASE + "/robots.txt")

    robots = urllib.robotparser.RobotFileParser()

    robots.parse(
        raw.decode("utf-8").splitlines()
    )

    return robots


def load_sitemap(robots):
    url = BASE + "/sitemap.xml"

    if not robots.can_fetch(USER_AGENT, url):
        raise ValueError("Sitemap access disallowed")

    root = ET.fromstring(fetch(url))

    urls = set()

    for node in root.iter():
        if node.tag.split("}")[-1] == "loc":
            value = (node.text or "").strip()

            if product_url(value):
                urls.add(value)

    return sorted(urls)


def normalize(value):
    return " ".join(
        str(value or "").upper().split()
    )


def exact_model(text, model):
    return re.search(
        r"(?<![A-Z0-9-])"
        + re.escape(normalize(model))
        + r"(?![A-Z0-9-])",
        normalize(text)
    ) is not None


def url_model_match(url, model):
    slug = urlsplit(url).path.rsplit("/", 1)[-1]

    slug = slug.removesuffix(".html").upper()

    model = normalize(model)

    # Match a complete slug component.
    # Never accept SC4408C as SC4408.

    return re.search(
        r"(?:^|-)"
        + re.escape(model)
        + r"(?:$|-)",
        slug
    ) is not None


class ProductParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.headings = []
        self.titles = []
        self.blocks = []
        self.stack = []
        self.hidden = 0

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style"):
            self.hidden += 1
            return

        if self.hidden:
            return

        if tag in (
            "title", "h1", "h2", "h3",
            "p", "li", "td", "th"
        ):
            self.stack.append([tag, []])

    def handle_data(self, data):
        if self.hidden:
            return

        for entry in self.stack:
            entry[1].append(data)

    def handle_endtag(self, tag):
        if tag in ("script", "style"):
            self.hidden = max(0, self.hidden - 1)
            return

        if self.hidden:
            return

        if not self.stack:
            return

        if self.stack[-1][0] != tag:
            return

        _, parts = self.stack.pop()

        text = " ".join(" ".join(parts).split())

        if not text:
            return

        if tag == "title":
            self.titles.append(text)

        elif tag in ("h1", "h2", "h3"):
            self.headings.append(text)

        else:
            self.blocks.append(text)


def inspect_page(raw, url, model):
    parser = ProductParser()

    parser.feed(
        raw.decode("utf-8", errors="replace")
    )

    headings = [
        value for value in parser.headings
        if exact_model(value, model)
    ]

    # Only accept explicit labelled model fields.
    # Generic mentions are not sufficient.

    model_fields = []

    for text in parser.blocks:
        if re.fullmatch(
            r"(?:MODEL(?:\s*(?:NO\.?|NUMBER))?"
            r"|PRODUCT MODEL|ITEM MODEL)"
            r"\s*[:：]?\s*"
            + re.escape(normalize(model)),
            normalize(text)
        ):
            model_fields.append(text)

    result = {
        "sourceUrl": url,
        "model": model,
        "pageTitles": parser.titles[:5],
        "headings": parser.headings[:30],
        "matchingHeadings": headings,
        "matchingModelFields": model_fields,
        "sha256": hashlib.sha256(raw).hexdigest(),
        "checkedAt": datetime.now(
            timezone.utc
        ).isoformat(),
        "status": "manual_review",
        "record": None
    }

    # Require both a product heading and explicit
    # model evidence before creating a record.

    if headings and model_fields:
        result["status"] = "evidence_candidate"

        result["record"] = {
            "brand": "LDNIO",
            "mpn": model,
            "productName": headings[0],
            "sourceUrl": url,
            "checkedAt": result["checkedAt"]
        }

    return result


def main():
    args = argparse.ArgumentParser()

    args.add_argument("discovery_report")
    args.add_argument("output_directory")
    args.add_argument(
        "--limit", type=int, default=5
    )

    config = args.parse_args()

    if not 1 <= config.limit <= 50:
        raise ValueError("Limit must be 1 to 50")

    report = json.loads(
        Path(config.discovery_report).read_text()
    )

    candidates = [
        row for row in report["results"]
        if normalize(row.get("brand")) == "LDNIO"
        and row.get("status") == "candidate"
        and row.get("suggestedMpn")
        and row.get("verificationPriority")
            not in ("excluded", "deferred")
    ]

    output = Path(config.output_directory)

    output.mkdir(
        mode=0o700,
        parents=True,
        exist_ok=False
    )

    robots = load_robots()
    urls = load_sitemap(robots)

    print("Manufacturer URLs:", len(urls))
    print("LDNIO candidates:", len(candidates))

    results = []
    records = []
    downloaded = {}
    requests = 0

    for candidate in candidates:
        model = candidate["suggestedMpn"]

        matches = [
            url for url in urls
            if url_model_match(url, model)
        ]

        entry = {
            "offerId": candidate["offerId"],
            "variantId": candidate["variantId"],
            "model": model,
            "matchingUrls": matches,
            "pages": [],
            "status": "manual_review"
        }

        if not matches:
            entry["reason"] = "NO_SITEMAP_MATCH"

        elif len(matches) > 3:
            entry["reason"] = "AMBIGUOUS_SITEMAP_MATCH"

        else:
            for url in matches:
                if not robots.can_fetch(USER_AGENT, url):
                    continue

                if url not in downloaded:
                    if requests >= config.limit:
                        entry["reason"] = "REQUEST_LIMIT"
                        break

                    requests += 1

                    try:
                        raw = fetch(url)

                        downloaded[url] = raw

                        filename = (
                            hashlib.sha256(
                                url.encode()
                            ).hexdigest()
                            + ".html"
                        )

                        (output / filename).write_bytes(raw)

                    except Exception as error:
                        entry["pages"].append({
                            "sourceUrl": url,
                            "error": str(error)
                        })

                        continue

                page = inspect_page(
                    downloaded[url], url, model
                )

                entry["pages"].append(page)

                if page["record"]:
                    records.append(page["record"])

                    entry["status"] = (
                        "evidence_candidate"
                    )

        results.append(entry)

        print(
            model,
            "| URLs:", len(matches),
            "|", entry["status"]
        )

    summary = {
        "manufacturerUrls": len(urls),
        "candidates": len(candidates),
        "productRequests": requests,
        "evidenceCandidates": sum(
            row["status"] == "evidence_candidate"
            for row in results
        ),
        "manufacturerRecords": len(records),
        "automaticallyVerified": 0,
        "databaseModifications": 0,
        "googleSubmissions": 0
    }

    (output / "manufacturer-records.json").write_text(
        json.dumps(records, indent=2)
    )

    (output / "collection-report.json").write_text(
        json.dumps({
            "summary": summary,
            "results": results
        }, indent=2)
    )

    print("\n===== COLLECTION SUMMARY =====")
    print(json.dumps(summary, indent=2))
    print("Output:", output)


if __name__ == "__main__":
    main()
