"""Rebuild the Sri Lanka Post directory using macOS PDFKit.

Download the source PDF from SOURCE, then run this script with its path.
Pass --lookup-html with a saved official lookup page to cross-check the import.
"""
import argparse
import hashlib
import html
import json
import re
import subprocess
import tempfile
from pathlib import Path

SOURCE = "https://slpost.gov.lk/wp-content/uploads/2022/11/POST-CODE-BOOK-.pdf"
LOOKUP_SOURCE = "https://slpost.gov.lk/postcode_new/"
VERSION = "Sri Lanka Post directory, November 2022 upload"
SHA256 = "c8ea0cc844a54daabcedd43a254ae0e48aaac14294c1b5fd2a41edee54f5ed22"
PAGE_COUNTS = [
    42, 43, 42, 42, 43, 43, 43, 43, 43, 43,
    43, 43, 43, 43, 43, 43, 43, 43, 43, 43,
    43, 43, 43, 43, 43, 43, 43, 43, 43, 43,
    43, 43, 43, 43, 43, 43, 43, 42, 42, 42,
    43, 42, 42, 41, 42, 42, 42, 42, 42, 19,
]
# The English district tag lacks its opening parenthesis on these source rows.
MISSING_PAREN = {"20000": "Kandy KY)", "71372": "Kannattota KE)"}


def extract(pdf):
    if hashlib.sha256(pdf.read_bytes()).hexdigest() != SHA256:
        raise ValueError("Source PDF checksum differs from the reviewed edition")
    script = Path(__file__).with_name("extract-sri-lanka-postcodes.swift")
    with tempfile.TemporaryDirectory() as cache:
        raw = subprocess.check_output(
            ["swift", "-module-cache-path", cache, str(script), str(pdf)], text=True
        )
    pages = raw.split("\f")[1:]
    if len(pages) != 55 or any(page.strip() for page in pages[:4] + pages[54:]):
        raise ValueError("Unexpected PDF page layout")

    records = []
    for page_number, page in enumerate(pages[4:54], 1):
        count = 0
        for line in filter(None, map(str.strip, page.splitlines())):
            if re.fullmatch(r"Department of Posts - Post Code Directory(?: Page \d+)?|Page \d+", line):
                continue
            line = re.sub(r"^Department of Posts - Post Code Directory (?=[0-9]{5} )", "", line)
            row = re.fullmatch(r"([0-9]{5})\s+(.+)", line)
            if not row:
                raise ValueError(f"Unrecognized row on page {page_number}: {line!r}")
            code, columns = row.groups()
            if code in MISSING_PAREN and columns.startswith(MISSING_PAREN[code]):
                name = columns.split()[0]
            else:
                match = re.match(r"^([ -~]+?)\s*\(\s*[A-Z]{2,3}\)", columns)
                if not match:
                    raise ValueError(f"Unrecognized English name for postcode {code}: {columns!r}")
                name = match[1].strip()
            if not name:
                raise ValueError(f"Empty English name for postcode {code}")
            records.append({"code": code, "locality": name})
            count += 1
        if count != PAGE_COUNTS[page_number - 1]:
            raise ValueError(f"Unexpected number of rows on page {page_number}: {count}")
    if len(records) != 2111 or len({r["code"] for r in records}) != 2111:
        raise ValueError("Unexpected record count or duplicate postal code")
    return sorted(records, key=lambda record: record["code"])


def verify_lookup(records, lookup_path):
    def normalized(value):
        return re.sub(r"[^a-z0-9]", "", html.unescape(value).lower())

    document = lookup_path.read_text(encoding="utf-8")
    selectors = re.findall(r'<select name="poid"[^>]*>(.*?)</select>', document, re.S)
    if len(selectors) != 2:
        raise ValueError("Expected two official lookup selectors")

    for index, selector in enumerate(selectors):
        options = re.findall(r'<option value="([0-9]{5})">\s*(.*?)\s*</option>', selector, re.S)
        lookup = dict(options)
        if len(options) != len(records) or set(lookup) != {row["code"] for row in records}:
            raise ValueError("Official lookup postcode coverage differs from the PDF")
        for row in records:
            code = row["code"]
            if index == 0 and not normalized(lookup[code]).startswith(normalized(row["locality"])):
                raise ValueError(f"Official lookup locality differs for {code}")
            if index == 1 and lookup[code].strip() != code:
                raise ValueError(f"Official lookup postcode label differs for {code}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pdf", type=Path)
    parser.add_argument("--lookup-html", type=Path)
    args = parser.parse_args()
    records = extract(args.pdf)
    if args.lookup_html:
        verify_lookup(records, args.lookup_html)

    metadata = {"source": SOURCE, "version": VERSION, "sourceSha256": SHA256, "lookupSource": LOOKUP_SOURCE}
    output = json.dumps(metadata, indent=2).removesuffix("\n}") + ',\n  "records": [\n'
    output += ",\n".join("    " + json.dumps(row, ensure_ascii=False) for row in records)
    target = Path(__file__).resolve().parents[1] / "src/data/sri-lanka-postcodes.json"
    target.write_text(output + "\n  ]\n}\n", encoding="utf-8")
