#!/usr/bin/env python3

from pathlib import Path
from html.parser import HTMLParser
from urllib.parse import urlparse
import xml.etree.ElementTree as ET
import argparse
import tempfile
import os
import re
import json
import subprocess
import fcntl
import hashlib
import sys
from variant_inventory import review_variant_migrations, scan_variants, validate_variant_inventory, active_variants, variant_id

TOOLS = Path(__file__).resolve().parents[1] / "tools"
sys.path.insert(0, str(TOOLS))
from hosting_config import merge_hosting_config, REVIEWED_PRODUCT_GATEWAY_SHA256

from landing_inventory import MARKER, validate_landings, check_replacement
from catalog_completeness import check_catalog_replacement
from shop_crawl import audit, valid, listing_file
from home_catalogue import replace_catalogue
from product_seo_recovery import (
    PublicationTransaction,
    atomic_write,
    ensure_variant_parent,
    variant_filename,
    sync_directory,
    pending_transactions,
    recover_pending
)
from decimal import Decimal, InvalidOperation
from urllib.parse import urljoin

parser = argparse.ArgumentParser()
parser.add_argument("--reviewed-landings", type=Path)
parser.add_argument("--reviewed-catalog", type=Path)
parser.add_argument("--reviewed-variants", type=Path)
parser.add_argument("--reviewed-variant-migrations", type=Path)
parser.add_argument("--variant-snapshots", action="store_true")
parser.add_argument("--stage", type=Path)
parser.add_argument("--live", required=True, type=Path)
parser.add_argument("--publish", action="store_true")
parser.add_argument(
    "--node",
    default=os.environ.get("SW_SEO_NODE") or "node"
)
parser.add_argument("--recovery-root", type=Path)
parser.add_argument("--recover-only", action="store_true")
parser.add_argument("--lock", type=Path)

args = parser.parse_args()

if args.publish and args.recover_only:
    parser.error("--publish and --recover-only are mutually exclusive")

if not args.recover_only and args.stage is None:
    parser.error("--stage is required")

if args.recovery_root is None:
    args.recovery_root = (
        args.live.resolve().parent
        / ("." + args.live.resolve().name + "-seo-recovery")
    )

if args.lock is None:
    args.lock = (
        args.live.resolve().parent
        / ("." + args.live.resolve().name + "-seo-publisher.lock")
    )

# Independent publisher lock protects direct Python
# execution as well as execution through the shell wrapper.

if args.publish or args.recover_only:
    if args.lock.is_symlink():
        raise RuntimeError("Unsafe publication lock")

    lock_path = args.lock.resolve()
    live_path = args.live.resolve()

    if lock_path == live_path or live_path in lock_path.parents:
        raise RuntimeError("Publication lock must be outside live website")

    lock_fd = os.open(
        lock_path,
        os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW,
        0o600
    )

    try:
        fcntl.flock(
            lock_fd,
            fcntl.LOCK_EX | fcntl.LOCK_NB
        )
    except BlockingIOError:
        os.close(lock_fd)
        raise RuntimeError("Another SEO publisher is running")

    # Keep the descriptor open until process termination.

if args.recover_only:
    for pending in pending_transactions(
        args.live,
        args.recovery_root
    ):
        if pending.manifest["state"] in {
            "publishing", "rolling_back"
        }:
            pending.verify_frontend_identity()

    count = recover_pending(
        args.live,
        args.recovery_root
    )

    print("Recovered transactions:", count)
    raise SystemExit(0)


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


# Phase 3A: Validate generated product content before publication.

class ProductContent(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.stack = []
        self.nodes = []
        self.scripts = {}
        self.script_types = {}
        self.preview_count = 0
        self.purchase_controls = []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        classes = set((attrs.get("class") or "").split())

        parent = self.stack[-1] if self.stack else {}

        preview = parent.get("preview", False)

        if tag == "main" and "data-static-product-preview" in attrs:
            preview = True
            self.preview_count += 1

        section = parent.get("section")

        if preview and tag == "section":
            if "static-product-details" in classes:
                section = "details"
            elif "static-product-specifications" in classes:
                section = "specifications"

        node = {
            "tag": tag,
            "attrs": attrs,
            "classes": classes,
            "preview": preview,
            "section": section,
            "text": []
        }

        self.nodes.append(node)

        if preview and tag in {
            "button", "form", "input", "select",
            "textarea", "iframe", "script"
        }:
            self.purchase_controls.append(tag)

        if tag not in {
            "area", "base", "br", "col", "embed",
            "hr", "img", "input", "link", "meta",
            "param", "source", "track", "wbr"
        }:
            self.stack.append(node)

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        self.handle_endtag(tag)

    def handle_data(self, data):
        for node in self.stack:
            node["text"].append(data)

    def handle_endtag(self, tag):
        for index in range(len(self.stack) - 1, -1, -1):
            node = self.stack[index]

            if node["tag"] != tag:
                continue

            if tag == "script":
                identifier = node["attrs"].get("id")

                if identifier:
                    self.scripts.setdefault(
                        identifier, []
                    ).append("".join(node["text"]))

                    self.script_types.setdefault(
                        identifier, []
                    ).append(node["attrs"].get("type"))

            del self.stack[index:]
            break

    def find(self, tag=None, section=None, class_name=None):
        return [
            node for node in self.nodes
            if node["preview"]
            and (tag is None or node["tag"] == tag)
            and (section is None or node["section"] == section)
            and (
                class_name is None
                or class_name in node["classes"]
            )
        ]


def normalized_text(value):
    return " ".join(str(value).split())


def node_text(node):
    return normalized_text("".join(node["text"]))


def read_json_script(content, identifier, expected_type,
                     required=True):
    values = content.scripts.get(identifier, [])

    if not values and not required:
        return None

    require(
        len(values) == 1,
        f"Missing or duplicate JSON script: {identifier}"
    )

    require(
        content.script_types.get(identifier) == [expected_type],
        f"Invalid JSON script type: {identifier}"
    )

    def reject_constant(value):
        raise ValueError(f"Invalid JSON constant: {value}")

    try:
        result = json.loads(
            values[0],
            parse_constant=reject_constant
        )
    except (ValueError, TypeError) as error:
        raise RuntimeError(
            f"Invalid JSON script: {identifier}"
        ) from error

    require(
        isinstance(result, dict),
        f"Invalid JSON object: {identifier}"
    )

    return result


def positive_decimal(value):
    if isinstance(value, bool) or value is None:
        return None

    try:
        number = Decimal(str(value))
    except (InvalidOperation, ValueError):
        return None

    if not number.is_finite() or number <= 0:
        return None

    return number


def numeric_value(value):
    if value is None:
        return Decimal(0)

    if isinstance(value, bool):
        return Decimal(int(value))

    if isinstance(value, str) and not value.strip():
        return Decimal(0)

    try:
        number = Decimal(str(value))
        return number if number.is_finite() else None
    except (InvalidOperation, ValueError):
        return None


def select_snapshot_variant(variants):
    active = [
        variant for variant in variants
        if variant.get("is_active") not in (False, 0, "0")
    ]

    for variant in active:
        default = variant.get("is_default")

        if default is True or (
            type(default) in (int, float) and default == 1
        ):
            return variant

    for variant in active:
        quantity = numeric_value(
            variant.get("available_quantity")
        )

        if (
            variant.get("in_stock") is not False
            and quantity is not None
            and quantity > 0
        ):
            return variant

    return active[0] if active else None


def valid_image_url(value):
    if not isinstance(value, str) or not value.strip():
        return False

    try:
        parsed = urlparse(value)

        return (
            parsed.scheme == "https"
            and bool(parsed.hostname)
            and parsed.username is None
            and parsed.password is None
            and parsed.path not in {
                "", "/", "/SWShareImage.png"
            }
        )
    except ValueError:
        return False


def expected_snapshot_image(product):
    images = product.get("images")
    primary = {}

    if isinstance(images, list):
        candidates = [
            image for image in images
            if isinstance(image, dict)
        ]

        primary = next(
            (
                image for image in candidates
                if image.get("is_primary")
            ),
            candidates[0] if candidates else {}
        )

    for value in (
        product.get("image"),
        product.get("image_url"),
        primary.get("url")
    ):
        if not isinstance(value, str) or not value.strip():
            continue

        candidate = urljoin(SITE, value.strip())

        if valid_image_url(candidate):
            return candidate

    return None


def clean_specification(value):
    if not isinstance(value, str):
        return ""

    value = value.strip()

    if not value or len(value) > 160:
        return ""

    if re.fullmatch(
        r"any|n/a|na|none|null|undefined|unknown|-",
        value,
        re.I
    ):
        return ""

    if re.search(r"[<>\x00-\x1f\x7f]", value):
        return ""

    return value


def expected_specifications(product, variant):
    rows = {}

    def add(label, value):
        cleaned = clean_specification(value)

        if cleaned:
            rows[label] = normalized_text(cleaned)

    attributes = (
        variant.get("attributes", {})
        if variant is not None
        else {}
    )

    if not isinstance(attributes, dict):
        attributes = {}

    if variant is not None:
        add("Variant SKU", variant.get("variant_sku"))
        add("Model", attributes.get("Model"))

        for label, units in (
            ("Capacity", "MB|GB|TB"),
            ("Cable Length", "mm|cm|m")
        ):
            value = clean_specification(
                attributes.get(label)
            )

            match = re.fullmatch(
                rf"(\d+(?:\.\d+)?)\s*(?:{units})",
                value,
                re.I
            )

            if match and Decimal(match.group(1)) > 0:
                add(label, value)

        storage = clean_specification(
            attributes.get("Storage Type")
        )

        if re.fullmatch(
            r"SSD|HDD|NVME|SATA", storage, re.I
        ):
            add("Storage Type", storage)

        ram = clean_specification(
            attributes.get("RAM Type")
        )

        if re.fullmatch(r"DDR[345]", ram, re.I):
            add("RAM Type", ram)

        add("Processor", attributes.get("Processor"))

        wireless = attributes.get("Wireless")

        if wireless is True or (
            isinstance(wireless, str)
            and wireless.strip().lower() == "true"
        ):
            add("Wireless", "Yes")

        elif wireless is False or (
            isinstance(wireless, str)
            and wireless.strip().lower() == "false"
        ):
            add("Wireless", "No")

    variant_condition = clean_specification(
        attributes.get("Condition")
    )

    product_condition = clean_specification(
        product.get("condition")
    )

    condition = variant_condition or product_condition

    if (
        condition.lower() in {
            "new", "used", "refurbished"
        }
        and (
            not variant_condition
            or not product_condition
            or variant_condition.lower()
                == product_condition.lower()
        )
    ):
        add("Condition", condition)

    warranty = clean_specification(
        product.get("warranty")
    )

    if re.fullmatch(
        r"[1-9]\d*\s+(?:month|months|year|years)",
        warranty,
        re.I
    ):
        add("Warranty", warranty)

    return rows


def validate_product_content(html, metadata, url, explicit_id=None, legacy=False):
    content = ProductContent()
    content.feed(html)
    content.close()

    robots = {
        token.strip().lower()
        for token in metadata.meta.get(
            "robots", ""
        ).split(",")
    }

    require(
        robots == {"noindex", "nofollow"} if explicit_id is not None else
        ({"index", "follow"}.issubset(robots) and not robots.intersection({"noindex", "nofollow", "none"})),
        "Invalid product robots metadata"
    )

    require(
        content.preview_count == 1,
        "Expected exactly one static product preview"
    )

    require(
        not content.purchase_controls,
        "Unexpected interactive controls in static preview"
    )

    details = content.find(
        tag="section",
        class_name="static-product-details"
    )

    require(
        len(details) == 1,
        "Missing or duplicate product details"
    )

    snapshot = read_json_script(
        content,
        "southwest-product-data",
        "application/json"
    )

    product = snapshot.get("product")
    variants = snapshot.get("variants")

    require(
        isinstance(product, dict),
        "Invalid embedded product"
    )

    require(
        isinstance(variants, list)
        and all(
            isinstance(variant, dict)
            for variant in variants
        ),
        "Invalid embedded variants"
    )

    require(
        product.get("path") == urlparse(url).path,
        "Embedded product path mismatch"
    )

    variant = select_snapshot_variant(variants) if explicit_id is None else active_variants(variants).get(explicit_id)
    require(explicit_id is None or variant is not None, "Missing selected variant")
    if explicit_id is not None:
        sku = variant.get("variant_sku")
        require(isinstance(sku, str) and sku.strip(), "Missing explicit variant SKU")
        sku_rows = [node_text(node) for node in content.find(tag="p", section="details")
                    if node_text(node).startswith("Product SKU:")]
        require(sku_rows == ["Product SKU: " + normalized_text(sku)], "Visible variant SKU mismatch")

    name = (
        product.get("item_name")
        or product.get("name")
        or product.get("product_name")
        or "Product"
    )

    name = normalized_text(name) or "Product"

    headings = content.find(tag="h1")

    require(
        len(headings) == 1
        and headings[0]["section"] == "details"
        and node_text(headings[0]) == name,
        "Visible product heading mismatch"
    )

    images = content.find(
        tag="img", section="details"
    )

    expected_image = expected_snapshot_image(product)

    if expected_image:
        require(
            len(images) == 1,
            "Missing or duplicate product image"
        )

        actual_image = images[0]["attrs"].get("src")

        require(
            valid_image_url(actual_image)
            and actual_image == expected_image,
            "Visible product image mismatch"
        )

        require(
            normalized_text(
                images[0]["attrs"].get("alt", "")
            ) == name,
            "Product image alt text mismatch"
        )
    else:
        require(
            not images,
            "Unexpected product image"
        )

    schema = read_json_script(
        content,
        "southwest-jsonld-product",
        "application/ld+json",
        required=False
    )

    prices = content.find(
        section="details",
        class_name="static-product-price"
    )

    availability = content.find(
        section="details",
        class_name="static-product-availability"
    )

    offer = None

    if schema is not None:
        require(
            schema.get("@type") == "Product",
            "Invalid product structured data type"
        )

        require(
            isinstance(schema.get("name"), str) and bool(schema["name"].strip()),
            "Structured product name mismatch"
        )

        require(
            variant is not None,
            "Product schema without selected variant"
        )

        offer = schema.get("offers")

        require(
            isinstance(offer, dict),
            "Invalid structured offer"
        )

    if offer is not None:
        require(
            offer.get("url") == (url if variant.get("id") is None else url + "?variant=" + variant_id(variant["id"]))
            or (legacy and offer.get("url") == url),
            "Structured offer URL mismatch"
        )

        require(
            offer.get("priceCurrency") == "LKR",
            "Invalid structured offer currency"
        )

        price = positive_decimal(offer.get("price"))

        require(
            price is not None,
            "Invalid structured offer price"
        )

        require(
            len(prices) == 1,
            "Missing or duplicate visible price"
        )

        visible_price = node_text(prices[0])

        require(
            visible_price.startswith("LKR "),
            "Invalid visible price currency"
        )

        visible_number = positive_decimal(
            visible_price[4:].replace(",", "")
        )

        require(
            visible_number == price,
            "Visible price differs from structured offer"
        )

        stock = offer.get("availability")

        labels = {
            "https://schema.org/InStock": "In stock",
            "https://schema.org/OutOfStock": "Out of stock"
        }

        if stock in labels:
            require(
                len(availability) == 1
                and node_text(availability[0])
                    == labels[stock],
                "Visible availability mismatch"
            )
        else:
            require(
                stock is None and not availability,
                "Unexpected availability"
            )

    else:
        require(
            not prices and not availability,
            "Visible offer without structured offer"
        )

    expected = expected_specifications(
        product, variant
    )

    sections = content.find(
        tag="section",
        class_name="static-product-specifications"
    )

    require(
        len(sections) == (1 if expected else 0),
        "Missing or unexpected specification section"
    )

    labels = content.find(
        tag="dt", section="specifications"
    )

    values = content.find(
        tag="dd", section="specifications"
    )

    require(
        len(labels) == len(values),
        "Invalid specification row structure"
    )

    actual = {}

    for label, value in zip(labels, values):
        key = node_text(label)

        require(
            key not in actual,
            f"Duplicate specification: {key}"
        )

        actual[key] = node_text(value)

    require(
        actual == expected,
        "Selected variant specifications mismatch"
    )

    if expected:
        headings = content.find(
            tag="h2", section="specifications"
        )

        expected_heading = (
            "Selected variant specifications"
            if variant is not None
            else "Product information"
        )

        require(
            len(headings) == 1
            and node_text(headings[0])
                == expected_heading,
            "Invalid specification heading"
        )



    return {
        "product": product,
        "variants": variants,
        "url": url,
        "schema": schema,
        "selectedVariant": variant,
        **({"explicitVariantId": explicit_id} if explicit_id is not None else {})
    }


def validate_catalog_offers(records):
    helper = (
        Path(__file__).resolve().parent
        / "validate-product-offers.mjs"
    )

    require(
        helper.is_file(),
        "Shared offer validation helper missing"
    )

    try:
        result = subprocess.run(
            [args.node, str(helper)],
            input=json.dumps(
                records,
                ensure_ascii=True,
                allow_nan=False
            ),
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=120,
            check=False
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        raise RuntimeError(
            "Shared offer validation could not execute"
        ) from error

    require(
        result.returncode == 0,
        "Catalog offer validation failed: "
        + result.stderr.strip()
    )

    try:
        response = json.loads(result.stdout)
    except ValueError as error:
        raise RuntimeError(
            "Invalid shared offer validation response"
        ) from error

    require(
        isinstance(response, dict)
        and response.get("validated") == len(records),
        "Shared offer validation count mismatch"
    )

    print("Catalog offers validated:", len(records))


require(source.is_dir(), "Generated product directory missing")
require(destination.is_dir(), "Live product directory missing")
require(not destination.is_symlink(), "Unsafe destination")
require(stage != live and stage not in live.parents and live not in stage.parents, "Stage and live must not overlap")
require(not source.is_symlink(), "Unsafe staged product directory")
require(not args.stage.is_symlink() and not args.live.is_symlink(), "Unsafe stage or live root")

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
offer_records = []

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


    try:
        offer_records.append(
            validate_product_content(
                content.decode("utf-8"),
                metadata,
                url
            )
        )
    except RuntimeError as error:
        raise RuntimeError(
            f"Content validation failed: {page.name}: {error}"
        ) from error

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

retired = []
previous_variants = scan_variants(live, public=True)
variant_root = stage / "product-variants"
require(not variant_root.is_symlink(), "Unsafe staged variant root")
require(args.variant_snapshots or (not variant_root.exists() and not previous_variants),
        "Variant snapshots require explicit --variant-snapshots")
if args.variant_snapshots:
    require(variant_root.is_dir(), "Missing staged variant inventory")
    # Never expose snapshots until the reviewed gateway and direct-path denial are live.
    gateway = live / "product-route.php"
    require(gateway.is_file() and not gateway.is_symlink() and
            hashlib.sha256(gateway.read_bytes()).hexdigest() == REVIEWED_PRODUCT_GATEWAY_SHA256,
            "Variant refresh requires reviewed live gateway")
    config = live / ".htaccess"
    require(config.is_file() and not config.is_symlink(), "Missing or unsafe live rewrite configuration")
    current = config.read_bytes()
    candidate = (TOOLS.parent / "public/.htaccess").read_bytes()
    require(merge_hosting_config(current, candidate) == current, "Variant refresh requires reviewed live rewrite configuration")
    proposed_variants, records = validate_variant_inventory(stage, {"product/" + page.name for page in pages})
    obsolete = previous_variants - proposed_variants
    print("Proposed variant inventory:", json.dumps(sorted(proposed_variants)))
    print("Variant snapshots to retire:", len(obsolete))
    migrations = review_variant_migrations(
        live, stage, previous_variants, proposed_variants, args.reviewed_variant_migrations,
        args.reviewed_catalog, expected,
    )
    print("Reviewed variant migrations:", json.dumps(migrations))
    if args.reviewed_variants:
        approved = json.loads(args.reviewed_variants.read_text())
        require(isinstance(approved, list) and all(isinstance(name, str) for name in approved)
                and len(approved) == len(proposed_variants) and set(approved) == proposed_variants,
                "Reviewed variant inventory differs from candidate")
    shell_meta = Metadata()
    shell_meta.feed(shell.decode("utf-8"))
    for name, record in zip(sorted(proposed_variants), records):
        data = (stage / name).read_bytes()
        meta = Metadata()
        meta.feed(data.decode("utf-8"))
        require(meta.canonical == [record["url"]] and meta.meta.get("og:url") == record["url"]
                and meta.meta.get("og:type") == "product", "Invalid variant metadata: " + name)
        require(meta.assets and meta.assets == shell_meta.assets, "Variant frontend assets differ: " + name)
        for asset in meta.assets:
            require((live / asset.lstrip("/")).is_file(), "Missing variant frontend asset: " + asset)
        offer_records.append(validate_product_content(data.decode("utf-8"), meta, record["url"], record["explicitVariantId"]))
        target = live / name
        if name not in previous_variants:
            new.append((target, data))
        elif target.read_bytes() != data:
            changed.append((target, data))
        else:
            unchanged += 1
    for name in sorted(obsolete):
        target = live / name
        # Validate ownership and exact old identity before retirement.
        meta = Metadata()
        old = target.read_text()
        meta.feed(old)
        url = SITE + "/product/" + target.parent.name
        require(meta.canonical == [url] and meta.meta.get("og:url") == url and meta.meta.get("og:type") == "product",
                "Unrecognized retired variant snapshot: " + name)
        validate_product_content(old, meta, url, target.stem)
        retired.append((target, b""))
    print("Validated variant snapshots:", len(proposed_variants))
elif args.reviewed_variants or args.reviewed_variant_migrations:
    raise RuntimeError("Reviewed variant inventory requires --variant-snapshots")

validate_catalog_offers(offer_records)

layout_marker = b'<meta name="southwest-shop-layout" content="1">'
if layout_marker in shell or (stage / "shop.html").exists():
    require(layout_marker in shell, "Listing generation requires a compatible frontend shell")
    check_catalog_replacement(live, expected, args.reviewed_catalog)
    crawl = audit(stage, expected, start="/shop")
    require(valid(crawl), "Invalid staged Shop crawl: " + str(crawl))
    listing_names = {"shop.html", *(file.name for file in stage.glob("shop-page-*.html"))}
    for name in sorted(listing_names):
        target = live / name
        require(listing_file(name) and not target.is_symlink(), "Unsafe listing target")
        content = (stage / name).read_bytes()
        require(layout_marker in content, "Incompatible listing HTML")
        listing_meta = Metadata()
        listing_meta.feed(content.decode("utf-8"))
        shell_meta = Metadata()
        shell_meta.feed(shell.decode("utf-8"))
        require(listing_meta.assets == shell_meta.assets, "Listing frontend assets differ")
        if not target.exists():
            new.append((target, content))
        else:
            require(target.is_file(), "Unsafe listing destination")
            old_content = target.read_bytes()
            require(layout_marker in old_content, "Unrecognized live listing file")
            if old_content != content:
                changed.append((target, content))
    for target in live.glob("shop-page-*.html"):
        if target.name not in listing_names and listing_file(target.name):
            require(target.is_file() and not target.is_symlink() and layout_marker in target.read_bytes(), "Unrecognized obsolete listing")
            retired.append((target, b""))

landing_urls = set()
if MARKER in shell:
    names, landing_urls = validate_landings(stage)
    obsolete = check_replacement(live,stage,names,args.reviewed_landings)
    shell_meta = Metadata()
    shell_meta.feed(shell.decode())
    for name in sorted(names):
        target = live/name
        require(not target.is_symlink(), "Unsafe landing destination")
        content = (stage/name).read_bytes()
        if name.endswith(".html"):
            head = Metadata()
            head.feed(content.decode())
            require(MARKER in content and head.assets == shell_meta.assets, "Incompatible landing shell")
        if not target.exists():
            new.append((target,content))
        elif target.read_bytes() != content:
            changed.append((target,content))
    retired.extend((live/name,b"") for name in sorted(obsolete))

home = live / "index.html"
require(home.is_file() and not home.is_symlink(), "Missing or unsafe live homepage")
old_home = home.read_bytes()
if b"<!-- southwest-home-catalogue:start -->" in old_home:
    home_meta = Metadata()
    home_meta.feed(old_home.decode("utf-8"))
    shell_meta = Metadata()
    shell_meta.feed(shell.decode("utf-8"))
    require(home_meta.assets == shell_meta.assets and home_meta.canonical == [SITE + "/"],
            "Homepage does not match the active frontend")
    highlights = json.loads((stage / "home-catalogue.json").read_text())
    new_home = replace_catalogue(old_home, highlights, expected, {url.removeprefix(SITE) for url in landing_urls})
    if new_home != old_home:
        changed.append((home, new_home))


if b'<meta name="southwest-product-lifecycle" content="1">' in shell:
    # The live gateway checks authoritative state before serving any snapshot.
    # Removing a previous file still requires independently reviewed inventory.
    filenames = {page.name for page in pages}
    stale = [file for file in destination.glob("*.html") if file.name not in filenames]
    require(not stale or args.reviewed_catalog is not None, "Obsolete snapshots require independently reviewed catalog")
    for file in stale:
        require(pattern.fullmatch(file.name) and not file.is_symlink() and file.is_file(), "Unsafe obsolete snapshot")
        old_html = file.read_text()
        old_meta = Metadata()
        old_meta.feed(old_html)
        old_url = SITE + "/product/" + file.stem
        require(old_meta.canonical == [old_url] and old_meta.meta.get("og:type") == "product",
                "Unrecognized obsolete product HTML")
        validate_product_content(old_html, old_meta, old_url, legacy=True)
        retired.append((file, b""))
    sitemap_path = live / "sitemap.xml"
    require(not sitemap_path.is_symlink() and sitemap_path.is_file(), "Missing or unsafe live sitemap")
    static_urls = {SITE + path for path in ("/", "/shop", "/categories", "/brands", "/offers", "/about",
                                            "/contact", "/faq", "/shipping", "/returns", "/privacy-policy", "/terms")}
    urls = [node.text for node in sitemap.findall("{*}url/{*}loc")]
    require(len(urls) == len(set(urls)) and set(urls) == static_urls | landing_urls | {SITE + path for path in expected},
            "Invalid lifecycle sitemap membership")
    content = (stage / "sitemap.xml").read_bytes()
    if sitemap_path.read_bytes() != content:
        changed.append((sitemap_path, content))



print("Validated pages:", len(pages))
print("New pages:", len(new))
print("Changed pages:", len(changed))
print("Files to retire:", len(retired))
print("Unchanged pages:", unchanged)

pending = pending_transactions(
    live,
    args.recovery_root
)

require(
    not pending,
    "Incomplete publication requires explicit recovery"
)

if not args.publish:
    print("DRY RUN: No live files modified.")
    raise SystemExit(0)

check_shell()

if new or changed or retired:

    transaction = PublicationTransaction.prepare(
        live,
        args.recovery_root,
        new,
        changed,
        retired
    )

    try:
        check_shell()

        transaction.bind_frontend_identity()

        check_shell()

        transaction.begin()

        for target, content in new + changed:
            check_shell()

            transaction.verify_original(target)

            if variant_filename(target.relative_to(live).as_posix()):
                ensure_variant_parent(live, target)

            atomic_write(
                target,
                content,
                mode=0o644
            )

        check_shell()

        for target, _ in retired:
            check_shell()
            transaction.verify_original(target)
            target.unlink()
            sync_directory(target.parent)
        if args.variant_snapshots:
            require(scan_variants(live, public=True) == proposed_variants, "Published variant inventory mismatch")
            for name in proposed_variants:
                require((live / name).read_bytes() == (stage / name).read_bytes(), "Published variant content mismatch: " + name)
        check_shell()
        transaction.commit()

    except BaseException as publication_error:

        print(
            "Publication failed:",
            publication_error,
            flush=True
        )

        try:
            state = transaction.reload()

            if state == "prepared":
                # No product replacement was permitted yet.
                transaction.manifest["state"] = "abandoned"
                transaction.save()

            elif state in {"publishing", "rolling_back"}:
                check_shell()
                transaction.rollback()

            elif state == "committed":
                print(
                    "Commit manifest already persisted. "
                    "Manual verification required."
                )

            else:
                raise RuntimeError(
                    f"Unexpected recovery state: {state}"
                )

        except BaseException as recovery_error:
            print(
                "Automatic recovery could not complete:",
                recovery_error,
                flush=True
            )

            print(
                "Recovery manifest:",
                transaction.manifest_path,
                flush=True
            )

            raise RuntimeError(
                "Publication requires manual recovery review"
            ) from recovery_error

        raise

else:
    print("No product snapshot changes require publication.")


print("Published new pages:", len(new))
print("Published updated pages:", len(changed))
print("Retired files:", len(retired))
print("Existing unchanged pages preserved:", unchanged)
print("Product SEO refresh complete.")
