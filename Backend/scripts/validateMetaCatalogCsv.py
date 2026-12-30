import argparse
import os
import csv
import json
import io
import re
import sys

from collections import Counter
from datetime import datetime
from decimal import Decimal
from urllib.parse import urlsplit, parse_qs

EXPECTED_HEADERS = [
    "id",
    "title",
    "description",
    "availability",
    "condition",
    "price",
    "link",
    "image_link",
    "brand",
    "sale_price",
    "sale_price_effective_date",
    "item_group_id",
    "additional_image_link",
    "video[0].url",
]

parser = argparse.ArgumentParser()
parser.add_argument("--media-feed", action="store_true")
parser.add_argument("--emit-rows", action="store_true")
options = parser.parse_args()

REQUIRED_FIELDS = [
    "id",
    "title",
    "description",
    "availability",
    "condition",
    "price",
    "link",
    "image_link",
]

errors = []
ids = set()
groups = Counter()
availability = Counter()
discounted = 0
dated_discounts = 0
additional_images = 0


def check(condition, product_id, message):
    if not condition:
        errors.append(f"{product_id}: {message}")


def parse_price(value):
    if not re.fullmatch(r"[0-9]+\.[0-9]{2} LKR", value):
        return None

    amount = Decimal(value.split()[0])

    return amount if amount > 0 else None


def valid_catalogue_cdn_url(value):
    base = os.environ.get("R2_PUBLIC_BASE_URL", "").strip().rstrip("/")

    if not base or not isinstance(value, str):
        return False

    try:
        parsed = urlsplit(base)

        if (
            parsed.scheme != "https"
            or not parsed.hostname
            or parsed.username
            or parsed.password
            or parsed.path
            or parsed.query
            or parsed.fragment
        ):
            return False

        return bool(re.fullmatch(
            re.escape(base)
            + r"/meta-catalog/images/[a-f0-9]{64}\.jpg",
            value
        ))
    except ValueError:
        return False


def valid_meta_image_url(value):
    if valid_catalogue_cdn_url(value):
        return True

    if options.media_feed:
        # Static media may use the media host, main host or existing API images.
        # Exclude credentials, redirects encoded in query strings and dot segments.
        return bool(re.fullmatch(
            r"https://(?:media\.southwest\.lk|api\.southwest\.lk|southwest\.lk)"
            r"/(?:images|uploads|meta-catalog)/(?:[A-Za-z0-9_-]+/)*"
            r"[A-Za-z0-9_-][A-Za-z0-9_.-]*\.(?:jpg|jpeg|png|webp)",
            value, re.IGNORECASE
        ))
    return isinstance(value, str) and bool(
        re.fullmatch(
            r"https://api\.southwest\.lk/uploads/"
            r"meta-catalog/images/[a-f0-9]{64}\.jpg",
            value
        )
    )


def valid_url(value, hostname, prefix):
    try:
        url = urlsplit(value)

        return (
            url.scheme == "https"
            and url.netloc == hostname
            and url.path.startswith(prefix)
            and len(url.path) > len(prefix)
        )
    except ValueError:
        return False


def valid_meta_video_url(value):
    if not isinstance(value, str) or not value:
        return False

    candidates = []

    for env_name, suffix in (
        ("FILE_BASE_URL", "/uploads/items/videos/"),
        ("R2_PUBLIC_BASE_URL", "/items/videos/"),
    ):
        base = os.environ.get(env_name, "").strip().rstrip("/")
        if not base:
            continue

        try:
            parsed_base = urlsplit(base)
            if (
                parsed_base.scheme != "https"
                or not parsed_base.hostname
                or parsed_base.username
                or parsed_base.password
                or parsed_base.query
                or parsed_base.fragment
            ):
                continue

            candidates.append(
                re.escape(base + suffix)
                + r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-"
                + r"[0-9a-f]{4}-[0-9a-f]{12}"
                + r"\.(?:webm|mp4|mov)"
            )
        except ValueError:
            continue

    return any(re.fullmatch(pattern, value, re.IGNORECASE)
               for pattern in candidates)


def valid_sale_period(value):
    try:
        start, end = value.split("/")

        start = datetime.fromisoformat(
            start.replace("Z", "+00:00")
        )

        end = datetime.fromisoformat(
            end.replace("Z", "+00:00")
        )

        return (
            start.tzinfo is not None
            and end.tzinfo is not None
            and start < end
        )
    except (ValueError, TypeError):
        return False


raw = sys.stdin.buffer.read().decode("utf-8", errors="strict")

reader = csv.DictReader(
    io.StringIO(raw, newline=""),
    strict=True
)

legacy_media_headers = EXPECTED_HEADERS[:-1]

if reader.fieldnames != EXPECTED_HEADERS:
    if not (
        options.media_feed
        and reader.fieldnames == legacy_media_headers
    ):
        raise SystemExit("ERROR: Unexpected CSV headers.")

legacy_media_format = reader.fieldnames == legacy_media_headers

row_count = 0
validated_rows = []

for row in reader:
    row_count += 1

    if legacy_media_format:
        row["video[0].url"] = ""

    if None in row or any(v is None for v in row.values()):
        errors.append(f"Row {row_count}: Invalid column count")
        continue

    product_id = row["id"]
    if options.emit_rows:
        validated_rows.append(row)

    check(
        bool(re.fullmatch(r"sw-v-[1-9][0-9]{0,19}", product_id)),
        product_id,
        "Invalid product identifier"
    )

    check(product_id not in ids, product_id, "Duplicate ID")
    ids.add(product_id)

    for field in REQUIRED_FIELDS:
        check(
            bool(row[field].strip()),
            product_id,
            f"Missing required field: {field}"
        )

    check(len(row["title"]) <= 150, product_id, "Title too long")
    check(
        len(row["description"]) <= 5000,
        product_id,
        "Description too long"
    )

    check(
        len(row["brand"]) <= 100,
        product_id,
        "Brand too long"
    )

    check(
        row["availability"] in {"in stock", "out of stock"},
        product_id,
        "Invalid availability"
    )

    availability[row["availability"]] += 1

    check(
        row["condition"] in {"new", "used", "refurbished"},
        product_id,
        "Invalid condition"
    )

    price = parse_price(row["price"])

    check(price is not None, product_id, "Invalid regular price")

    check(
        valid_url(row["link"], "southwest.lk", "/product/"),
        product_id,
        "Invalid product URL"
    )

    try:
        variant = parse_qs(
            urlsplit(row["link"]).query
        ).get("variant", [])

        check(
            variant == [product_id.removeprefix("sw-v-")],
            product_id,
            "Product URL variant does not match catalog ID"
        )
    except ValueError:
        errors.append(f"{product_id}: Malformed product URL")

    check(
        valid_meta_image_url(row["image_link"]),
        product_id,
        "Invalid primary image URL"
    )

    if row["video[0].url"]:
        check(
            valid_meta_video_url(row["video[0].url"]),
            product_id,
            "Invalid product video URL"
        )

    if row["sale_price"]:
        discounted += 1

        sale = parse_price(row["sale_price"])

        check(
            sale is not None and price is not None and sale < price,
            product_id,
            "Invalid sale price"
        )

        if row["sale_price_effective_date"]:
            dated_discounts += 1

            check(
                valid_sale_period(row["sale_price_effective_date"]),
                product_id,
                "Invalid campaign date range"
            )
    else:
        check(
            not row["sale_price_effective_date"],
            product_id,
            "Campaign dates without a sale price"
        )

    if row["item_group_id"]:
        groups[row["item_group_id"]] += 1

        check(
            bool(re.fullmatch(
                r"sw-p-[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}",
                row["item_group_id"]
            )),
            product_id,
            "Invalid group identifier"
        )

    if row["additional_image_link"]:
        images = row["additional_image_link"].split(",")

        additional_images += len(images)

        check(len(images) <= 10, product_id, "Too many images")

        check(
            len(images) == len(set(images)),
            product_id,
            "Duplicate additional images"
        )

        for image in images:
            check(
                valid_meta_image_url(image),
                product_id,
                "Invalid additional image URL"
            )

            check(
                image != row["image_link"],
                product_id,
                "Primary image repeated in additional images"
            )

if not row_count:
    errors.append("Catalog contains no product rows.")

if options.emit_rows:
    if errors:
        raise SystemExit("ERROR: Catalogue validation failed.")
    print(json.dumps(validated_rows, ensure_ascii=False))
    raise SystemExit(0)

print("\nMETA CATALOG CSV VALIDATION")
print("=" * 60)
print(f"CSV columns:             {len(EXPECTED_HEADERS)}")
print(f"Product variants:        {row_count}")
print(f"Unique IDs:              {len(ids)}")
print(f"In stock:                {availability['in stock']}")
print(f"Out of stock:            {availability['out of stock']}")
print(f"Discounted variants:     {discounted}")
print(f"Dated discounts:         {dated_discounts}")
print(f"Product groups:          {len(groups)}")
print(f"Grouped variants:        {sum(groups.values())}")
print(f"Additional images:       {additional_images}")
print(f"Validation errors:       {len(errors)}")

if errors:
    print("\nVALIDATION ERRORS")

    for error in errors:
        print(error)

    raise SystemExit(1)

print("\nSUCCESS: All CSV rows passed local validation.")
