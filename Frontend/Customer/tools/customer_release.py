"""Validate a customer build and prepare private release/recovery trees. No live writes."""
import argparse
import fcntl
import hashlib
from html.parser import HTMLParser
import json
import os
import platform
import tempfile
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import xml.etree.ElementTree as ET

from hosting_config import merge_hosting_config, REVIEWED_PRODUCT_GATEWAY_SHA256

CUSTOMER = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(CUSTOMER / "scripts"))
from landing_inventory import MARKER, validate_landings, check_replacement
from catalog_completeness import check_catalog_replacement
from shop_crawl import audit, valid
from home_catalogue import replace_catalogue
from variant_inventory import review_variant_migrations, scan_variants, validate_variant_inventory

ORIGIN = "https://southwest.lk"
LANDINGS = "shop offers categories brands contact faq shipping returns about privacy-policy terms".split()
PAGES = {"index.html", "404.html", "app-shell.html", *(name + ".html" for name in LANDINGS)}
IDENTITY = r"[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*-[\da-fA-F]{8}(?:-[\da-fA-F]{4}){3}-[\da-fA-F]{12}"
BUNDLE = re.compile(r"assets/[\w.-]+-[\w-]{8}\.(?:js|css|woff2?|svg|png|webp|jpg)")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(path):
    h = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


def scan(root):
    """Never follow a symlink or accept a special file in a managed tree."""
    require(root.is_dir() and not root.is_symlink(), f"Expected directory: {root}")
    files = set()
    for entry in root.rglob("*"):
        mode = entry.lstat().st_mode
        require(stat.S_ISREG(mode) or stat.S_ISDIR(mode), f"Unexpected file type: {entry}")
        if stat.S_ISREG(mode):
            files.add(entry.relative_to(root).as_posix())
    return files


class Head(HTMLParser):
    def __init__(self):
        super().__init__()
        self.canonicals = []
        self.resources = set()
        self.entries = set()
        self.og_urls = []
        self.robots = []
        self.jsonld = 0
        self.snapshot = None
        self.in_snapshot = False

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == "meta" and a.get("property") == "og:url":
            self.og_urls.append(a.get("content"))
        if tag == "meta" and a.get("name", "").lower() == "robots":
            self.robots.append(a.get("content"))
        if tag == "script":
            self.jsonld += a.get("type") == "application/ld+json"
            self.in_snapshot = a.get("id") == "southwest-product-data"
        if tag == "link" and "canonical" in a.get("rel", "").lower().split():
            self.canonicals.append(a.get("href"))
        if tag in {"link", "script", "img"}:
            value = a.get("href") or a.get("src") or ""
            if value.startswith("/") and not value.startswith("//"):
                self.resources.add(value[1:].split("?")[0])
        if tag == "script" and a.get("type") == "module":
            self.entries.add(a.get("src"))


    def handle_endtag(self, tag):
        if tag == "script":
            self.in_snapshot = False

    def handle_data(self, data):
        if self.in_snapshot:
            self.snapshot = json.loads(data)["product"]


def listing_pages(dist, product_count):
    if b'name="southwest-shop-layout" content="1"' not in (dist/"app-shell.html").read_bytes():
        return set()
    return {"browse-filtered.html", "shop-filtered.html", *("shop-page-" + str(n) + ".html" for n in range(2, (product_count+19)//20+1))}


def build_inventory(dist):
    files = scan(dist)
    tracked = subprocess.check_output(
        ["git", "ls-files", "-z", "--", "public"], cwd=CUSTOMER
    ).decode().split("\0")
    public = {name[len("public/"):] for name in tracked if name}
    # 404.html belongs to the generated page payload even before its first commit.
    public -= PAGES
    manifest = json.loads((dist / ".vite/manifest.json").read_text())
    bundles = set()
    for row in manifest.values():
        require(all(key in manifest for key in row.get("imports", []) + row.get("dynamicImports", [])),
                "Unresolved Vite import")
        bundles.update([row["file"], *row.get("css", []), *row.get("assets", [])])
    require(all(BUNDLE.fullmatch(path) for path in bundles), "Unexpected Vite output path")
    entry = manifest["index.html"]["file"]

    xml = ET.parse(dist / "sitemap.xml")
    locations = [node.text for node in xml.findall("{*}url/{*}loc")]
    require(len(set(locations)) == len(locations), "Duplicate sitemap location")
    static = {ORIGIN + "/", *(ORIGIN + "/" + name for name in LANDINGS)}
    require(static <= set(locations), "Missing static sitemap location")
    taxonomy, landing_urls = set(), set()
    if MARKER in (dist/"app-shell.html").read_bytes():
        taxonomy, landing_urls = validate_landings(dist)
        require(landing_urls <= set(locations), "Missing landing sitemap URLs")
        static |= landing_urls
        public.add("landing-route.php")
    products = set()
    for url in set(locations) - static:
        require(re.fullmatch(re.escape(ORIGIN) + "/product/" + IDENTITY, url), "Invalid product location")
        products.add(url[len(ORIGIN) + 1:] + ".html")
    listing = listing_pages(dist,len(products))
    if b'name="southwest-product-lifecycle" content="1"' in (dist/"app-shell.html").read_bytes():
        public.add("product-route.php")
    variants, records = validate_variant_inventory(dist, products)
    if records:
        subprocess.run([os.environ.get("SW_SEO_NODE") or "node", str(CUSTOMER / "scripts/validate-product-offers.mjs")],
                       input=json.dumps(records), text=True, capture_output=True, check=True, timeout=120)
    require(not variants or b'name="southwest-product-lifecycle" content="1"' in (dist / "app-shell.html").read_bytes(),
            "Variant snapshots require lifecycle gateway")
    require(not variants or digest(dist / "product-route.php") == REVIEWED_PRODUCT_GATEWAY_SHA256,
            "Variant snapshots require reviewed variant gateway")
    config = (dist / ".htaccess").read_bytes()
    if b"utility-shell.html [END]" in config:
        public.update({"utility-shell.html", "storefront-seo-route.php"})
    expected = taxonomy | listing | PAGES | products | variants | public | bundles | {".vite/manifest.json", ".vite/ssr-manifest.json"}
    if "home-catalogue.json" in files:
        highlights = json.loads((dist / "home-catalogue.json").read_bytes())
        homepage = (dist / "index.html").read_bytes()
        validated = replace_catalogue(homepage, highlights, {"/" + f[:-5] for f in products},
                                      {url.removeprefix(ORIGIN) for url in landing_urls})
        require(validated.replace(b"&#x27;", b"&#39;") == homepage.replace(b"&#x27;", b"&#39;"),
                "Homepage HTML does not match the generated highlight inventory")
        expected.add("home-catalogue.json")
    require(files == expected, f"Unexpected or missing build files: {sorted(files ^ expected)}")
    require(all((dist / f).stat().st_size for f in expected), "Empty build file")
    require(config == (CUSTOMER / "public/.htaccess").read_bytes(),
            "Stale candidate rewrite configuration")
    for name in PAGES | products | listing | ({"utility-shell.html"} & files):
        head = Head()
        head.feed((dist / name).read_text())
        url = ORIGIN + "/" + ("" if name == "index.html" else name[:-5])
        if name.startswith("shop-page-"):
            url = ORIGIN + "/shop/page/" + name[len("shop-page-"):-5]
        elif name == "shop-filtered.html":
            url = ORIGIN + "/shop"
        canonical = [] if name in {"app-shell.html", "utility-shell.html", "404.html", "browse-filtered.html"} else [url]
        require(head.og_urls == canonical, f"Incorrect OG URL: {name}")
        if name in products:
            item = head.snapshot or {}
            require(name == f"product/{item.get('slug', '').strip()}-{item.get('public_id', '').strip()}.html",
                    f"Product snapshot identity mismatch: {name}")
        require(head.canonicals == canonical, f"Incorrect canonical: {name}")
        if name == "utility-shell.html":
            require(head.robots == ["noindex, nofollow"] and not head.jsonld, "Unsafe utility shell metadata")
        require(head.resources <= files, f"Missing HTML resource: {name}")
        if name != "404.html":
            require(head.entries == {"/" + entry}, f"Wrong module entry: {name}")
    for name in (taxonomy - {"landing-inventory.json"}) | variants:
        head = Head()
        head.feed((dist/name).read_text())
        require(head.entries == {"/"+entry} and head.resources <= files, "Wrong snapshot shell or missing asset: "+name)
        if name in variants:
            require(head.og_urls == [ORIGIN + "/product/" + Path(name).parent.name], "Incorrect variant OG URL: " + name)
    return bundles, products, public


def live_products(root):
    tree = root / "product"
    if not tree.exists() and not tree.is_symlink():
        return set(), set()
    files = scan(tree)
    legacy = set()
    for path in tree.iterdir():
        if path.is_dir():
            require(re.fullmatch(IDENTITY, path.name) and
                    (path / "index.html").is_file() and {f.name for f in path.iterdir()} == {"index.html"}, f"Unknown product directory: {path}")
            legacy.add(path.name)
    for name in files:
        require(re.fullmatch(IDENTITY + r"(?:\.html|/index\.html)", name), f"Unknown product file: {name}")
    return {"product/" + f for f in files}, legacy


def copy_files(source, target, names):
    for name in sorted(names):
        output = target / name
        output.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source / name, output)
        require(digest(output) == digest(source / name), f"Copy verification failed: {name}")


def inspect(dist, root, reviewed_catalog=None, reviewed_landings=None, reviewed_variant_migrations=None):
    bundles, products, public = build_inventory(dist)
    pages = PAGES | listing_pages(dist,len(products))
    if "shop-filtered.html" in pages:
        paths = {"/" + name[:-5] for name in products}
        require(valid(audit(dist, paths)), "Incomplete Shop discovery in release")
        check_catalog_replacement(root, paths, reviewed_catalog)
    lifecycle = b'name="southwest-product-lifecycle" content="1"' in (dist/"app-shell.html").read_bytes()
    lifecycle_files = {"product-route.php", "sitemap.xml"} if lifecycle else set()
    if (dist / "utility-shell.html").is_file():
        seo_gateway = "storefront-seo-route.php"
        gateway_target = root / seo_gateway
        require((dist / seo_gateway).read_bytes() == (CUSTOMER / "public" / seo_gateway).read_bytes()
                and not gateway_target.is_symlink()
                and (not gateway_target.exists() or digest(gateway_target) == digest(dist / seo_gateway)
                     or (digest(gateway_target) == "088a99caafab6491422484f8411651d7d55fbe649a55bf598ddccd7be67fba33"
                         and digest(dist / seo_gateway) == "1a0299bed761949e8ba11367e1deb1a519981dfcc370799cc2b10445fedefb74")),
                "Unrecognized storefront SEO gateway")
        lifecycle_files.add(seo_gateway)
        lifecycle_files.add("utility-shell.html")
    obsolete_landings = set()
    if MARKER in (dist/"app-shell.html").read_bytes():
        taxonomy, _ = validate_landings(dist)
        pages |= taxonomy
        obsolete_landings = check_replacement(root,dist,taxonomy,reviewed_landings)
        lifecycle_files.add("landing-route.php")
        gateway = root/"landing-route.php"
        require((dist/"landing-route.php").read_bytes() == (CUSTOMER/"public/landing-route.php").read_bytes()
                and not gateway.is_symlink() and (not gateway.exists() or digest(gateway)==digest(dist/"landing-route.php") or
                     (digest(gateway) == "fc6b94e33fab7a3e67e874b90faa7bcaa417ba7a446e9103eef7077226467019" and
                      digest(dist/"landing-route.php") == "8bd4ec5984445b7fdbfd1e383af7de9d582d7058109cb885f1755be2dfe837bc") or
                     (digest(gateway) == "8bd4ec5984445b7fdbfd1e383af7de9d582d7058109cb885f1755be2dfe837bc" and
                      digest(dist/"landing-route.php") == "b2239ea3b382893496a7db1f81b8b22e0ac464a62c583a940ac0e4b03d868357")),
                "Unrecognized landing gateway")
    previous, legacy = live_products(root)
    variants = scan_variants(dist)
    previous_variants = scan_variants(root, public=True)
    require(not previous_variants or (dist / "product-variants").is_dir(), "Variant-enabled live site requires variant candidate inventory")
    variant_migrations = review_variant_migrations(
        root, dist, previous_variants, variants, reviewed_variant_migrations, reviewed_catalog,
        {"/" + name[:-5] for name in products},
    )
    if lifecycle:
        require((dist/"product-route.php").read_bytes() == (CUSTOMER/"public/product-route.php").read_bytes(),
                "Unreviewed product gateway")
        gateway = root/"product-route.php"
        require(not gateway.is_symlink() and (not gateway.exists() or
                (gateway.is_file() and (digest(gateway) == digest(dist/"product-route.php") or
                 (digest(gateway) == "f28ca7befa753d6d678e83281f39a837ed6818d643817a7f121815a2cbff3486" and
                  digest(dist/"product-route.php") == REVIEWED_PRODUCT_GATEWAY_SHA256)))),
                "Unrecognized live product gateway requires ownership review")
        if any(name.removesuffix("/index.html").removesuffix(".html") + ".html" not in products for name in previous):
            require(reviewed_catalog is not None, "Obsolete snapshots require independently reviewed catalog")

    old_listings = obsolete_landings.copy()
    for name in listing_pages(dist,len(products)):
        existing = root / name
        if existing.exists() or existing.is_symlink():
            require(existing.is_file() and not existing.is_symlink() and b'name="southwest-shop-layout" content="1"' in existing.read_bytes(),
                    "Unrecognized file at listing destination")
    for file in root.glob("shop-page-*.html"):
        require(re.fullmatch(r"shop-page-[1-9][0-9]{0,3}\.html", file.name) and not file.is_symlink()
                and file.is_file() and b'name="southwest-shop-layout" content="1"' in file.read_bytes(), "Unrecognized listing file")
        old_listings.add(file.name)
    # Shared static resources are prerequisites. Their ownership is outside this
    # release; refuse to silently replace an old or missing version.
    require((root / "assets").is_dir() and not (root / "assets").is_symlink(), "Invalid assets directory")
    old_assets = {"assets/" + name for name in scan(root / "assets")}
    unknown_assets = {name for name in old_assets - public if not BUNDLE.fullmatch(name)}
    require(not unknown_assets, f"Unclassified live assets need ownership review: {sorted(unknown_assets)}")
    require(products or not previous, "Empty product build would replace existing catalog")
    for name in public | bundles | pages:
        target = root / name
        for part in [target, *target.parents]:
            if part == root:
                break
            require(not part.is_symlink(), f"Symlink in managed path: {part}")
        require(not target.exists() or target.is_file(), f"Unexpected destination: {target}")
    for name in public - lifecycle_files - {".htaccess", "robots.txt", "sitemap.xml"}:
        require((root / name).is_file() and digest(root / name) == digest(dist / name),
                f"Shared static resource needs separate review: {name}")
    for name in bundles:
        if (root / name).exists():
            require(digest(root / name) == digest(dist / name), f"Immutable asset collision: {name}")
    require((root / ".htaccess").is_file(), "Live rewrite configuration missing")
    inventory = {
        "legacy_directories": sorted(legacy),
        "previous_snapshots": sorted(previous),
        "new_snapshots": sorted(products),
        "previous_variant_snapshots": sorted(previous_variants),
        "new_variant_snapshots": sorted(variants),
        "variant_migrations": variant_migrations,
        "retire_variant_snapshots": sorted(previous_variants - variants),
        "retire_with_previous_tree": sorted(previous - products),
        "retain_existing_assets": sorted(old_assets - bundles),
        "root_symlinks_outside_payload": sorted(p.name for p in root.iterdir() if p.is_symlink()),
        "assets_first": sorted(bundles),
        "obsolete_listing_files": sorted(old_listings-pages),
        "pages_last": sorted(pages),
        "preserve": sorted(public - lifecycle_files - {".htaccess"}),
        "untouched_root_entries": sorted(p.name for p in root.iterdir()
            if p.name not in pages | {"product", "product-variants", ".htaccess", "assets"}),
        "live_config_sha256": digest(root / ".htaccess"),
        "candidate_config_sha256": digest(dist / ".htaccess"),
    }
    payload = bundles | products | variants | pages | lifecycle_files
    backup = previous | previous_variants | old_listings | pages | lifecycle_files | (bundles & old_assets) | {".htaccess"}
    return inventory, payload, backup


def validate_private_location(out, system, home, temp_root):
    """Restrict release output to approved private locations."""

    require(out.is_absolute(), "Output path must be absolute")

    forbidden = {"public_html", "public_www", "www", "htdocs"}

    require(
        not any(part.lower() in forbidden for part in out.parts),
        "Release output cannot be inside a public web directory",
    )

    if system == "Linux":
        require(
            home == Path("/home/southwes"),
            "Unexpected production account home",
        )

        approved = home / "southwest-releases"

        require(
            approved in out.parents,
            "Production output must be inside southwest-releases",
        )

        require(
            approved.is_dir() and not approved.is_symlink(),
            "Approved release directory is missing or unsafe",
        )

        require(
            approved.stat().st_uid == os.getuid()
            and stat.S_IMODE(approved.stat().st_mode) == 0o700,
            "Approved release directory must be account-owned and 0700",
        )

    elif system == "Darwin":
        require(
            temp_root in out.parents,
            "Local rehearsal output must be inside the system temporary directory",
        )

    else:
        raise ValueError("Unsupported release preparation environment")


def private_output(path, excluded):
    require(
        path.name not in {"", ".", ".."},
        "Invalid output directory name",
    )

    raw_parent = path.parent.absolute()

    require(
        ".." not in raw_parent.parts,
        "Parent traversal is not permitted",
    )

    parent = raw_parent.resolve(strict=True)

    # macOS may expose /var through its system-managed /private alias.
    # Other unexpected parent aliases require review.
    require(
        raw_parent == parent
        or (
            platform.system() == "Darwin"
            and str(raw_parent).startswith("/var/")
            and parent == Path("/private") / raw_parent.relative_to("/")
        ),
        "Unexpected symlink or alias in output parent",
    )

    require(
        parent.is_dir()
        and parent.stat().st_uid == os.getuid()
        and stat.S_IMODE(parent.stat().st_mode) == 0o700,
        "Output parent must be account-owned and 0700",
    )

    out = parent / path.name

    validate_private_location(
        out,
        platform.system(),
        Path.home().resolve(),
        Path(tempfile.gettempdir()).resolve(),
    )

    for tree in excluded:
        tree = tree.resolve()

        require(
            out != tree
            and tree not in out.parents
            and out not in tree.parents,
            "Output must be separate from the inputs",
        )

    out.mkdir(mode=0o700)

    require(
        stat.S_IMODE(out.stat().st_mode) == 0o700,
        "Created output directory has unexpected permissions",
    )

    return out


def restore(job, destination):
    expected = json.loads((job / "backup-sha256.json").read_text())
    backup = job / "backup"
    require((job / "READY").is_file() and scan(backup) == set(expected), "Incomplete backup")
    for name, checksum in expected.items():
        require(digest(backup / name) == checksum, f"Backup mismatch: {name}")
    live = Path((job / "live-root").read_text())
    out = private_output(destination, [job, live])
    copy_files(backup, out, expected)
    print("Verified previous managed files restored to private recovery directory:", out)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    for action in ("inventory", "prepare"):
        cmd = sub.add_parser(action)
        cmd.add_argument("--reviewed-landings", type=Path)
        cmd.add_argument("--reviewed-catalog", type=Path)
        cmd.add_argument("--reviewed-variant-migrations", type=Path)
        cmd.add_argument("dist", type=Path)
        cmd.add_argument("live", type=Path)
        if action == "prepare":
            cmd.add_argument("private_job", type=Path)
    cmd = sub.add_parser("restore-preview")
    cmd.add_argument("private_job", type=Path)
    cmd.add_argument("private_destination", type=Path)
    args = parser.parse_args()
    if args.command == "restore-preview":
        return restore(args.private_job.resolve(strict=True), args.private_destination)
    require(not args.live.is_symlink() and not args.dist.is_symlink(), "Resolve root symlinks with hosting operator")
    dist, live = args.dist.resolve(strict=True), args.live.resolve(strict=True)
    require(dist != live and dist not in live.parents and live not in dist.parents, "Overlapping roots")
    with_dir = os.open(live, os.O_RDONLY | os.O_DIRECTORY)
    try:
        fcntl.flock(with_dir, fcntl.LOCK_EX | fcntl.LOCK_NB)
        inventory, payload, backup = inspect(dist, live, args.reviewed_catalog, args.reviewed_landings, args.reviewed_variant_migrations)

        live_config = (live / ".htaccess").read_bytes()
        candidate_config = (dist / ".htaccess").read_bytes()

        merged_config = merge_hosting_config(
            live_config,
            candidate_config,
        )

        config_checksums = {
            "live": hashlib.sha256(live_config).hexdigest(),
            "candidate": hashlib.sha256(candidate_config).hexdigest(),
            "merged": hashlib.sha256(merged_config).hexdigest(),
        }

        require(
            config_checksums["live"] == inventory["live_config_sha256"],
            "Live configuration changed during inspection",
        )

        require(
            config_checksums["candidate"] == inventory["candidate_config_sha256"],
            "Candidate configuration changed during inspection",
        )

        inventory["merged_config_sha256"] = config_checksums["merged"]

        if args.command == "inventory":
            print(json.dumps(inventory, indent=2))
            return
        out = private_output(args.private_job, [dist, live])
        backup = {name for name in backup if (live / name).exists()}
        copy_files(dist, out / "payload", payload)
        copy_files(live, out / "backup", backup)
        for move in inventory["variant_migrations"]:
            require(digest(out / "backup" / move["from"]) == move["before_sha256"],
                    "Migration source changed after review: " + move["from"])
        for file, value in [
            ("inventory.json", inventory),
            ("backup-sha256.json", {f: digest(out / "backup" / f) for f in sorted(backup)}),
            ("payload-sha256.json", {f: digest(out / "payload" / f) for f in sorted(payload)}),
        ]:
            (out / file).write_text(json.dumps(value, indent=2))
        (out / "live-root").write_text(str(live))
        require(
            digest(out / "backup/.htaccess") == config_checksums["live"],
            "Backed-up hosting configuration mismatch",
        )

        (out / "candidate.htaccess").write_bytes(candidate_config)
        (out / "merged.htaccess").write_bytes(merged_config)

        require(
            digest(out / "candidate.htaccess") == config_checksums["candidate"],
            "Candidate configuration copy mismatch",
        )

        require(
            digest(out / "merged.htaccess") == config_checksums["merged"],
            "Merged configuration copy mismatch",
        )

        (out / "hosting-config-sha256.json").write_text(
            json.dumps(config_checksums, indent=2)
        )

        require(
            digest(live / ".htaccess") == config_checksums["live"],
            "Live configuration changed during preparation",
        )

        require(
            digest(dist / ".htaccess") == config_checksums["candidate"],
            "Candidate configuration changed during preparation",
        )
        (out / "READY").write_text("Prepared for operator review only. No production activation.\n")
        print("Prepared private package:", out)
    finally:
        os.close(with_dir)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, ET.ParseError, subprocess.CalledProcessError) as error:
        sys.exit(f"Release stopped: {error}")
