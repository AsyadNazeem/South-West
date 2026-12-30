"""Verify the reported slug transition and fail-closed migration approvals."""
from copy import deepcopy
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
from variant_inventory import review_variant_migrations, scan_variants, validate_variant_inventory

UUID = "b3bb57e9-3193-4fd0-98f0-a54f727067c7"
OLD = "adjustable-gas-spring-monitor-desk-single-arm-model-bdh-1"
NEW = "adjustable-gas-spring-monitor-desk-single-arm-model-bd-1"
ADDED_UUID = "6ec7049e-99e2-4809-910c-b695086d4f25"
ADDED = "bdh-1-adjustable-gas-spring-monitor-desk-arm-mount-for-17-32-inch-monitors"


def snapshot(root, slug, uuid=UUID, variant="239", product_id=199):
    parent = slug + "-" + uuid
    route = "/product/" + parent
    html = (
        f'<link rel="canonical" href="https://southwest.lk{route}">'
        '<meta name="robots" content="noindex, nofollow">'
        '<script id="southwest-product-data" type="application/json">'
        + json.dumps({"product": {"id": product_id, "slug": slug, "public_id": uuid, "path": route},
                      "variants": [{"id": variant}]}) + '</script>'
        '<script id="southwest-jsonld-product" type="application/ld+json">'
        + json.dumps({"offers": {"url": f"https://southwest.lk{route}?variant={variant}"}}) + '</script>'
    )
    name = f"product-variants/{parent}/{variant}.html"
    for file in (root / name, root / f"product/{parent}.html"):
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(html)
    return name


class Migrations(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.base = Path(temporary.name)
        self.live, self.stage = self.base / "live", self.base / "stage"
        self.old = snapshot(self.live, OLD)
        self.new = snapshot(self.stage, NEW)
        self.approval, self.catalog = self.base / "approval", self.base / "catalog"
        self.moves = [{"from": self.old, "to": self.new, "product_uuid": UUID, "variant_id": "239"}]

    def check(self, approval=True, catalog=True):
        parents = {file.relative_to(self.stage).as_posix() for file in (self.stage / "product").glob("*.html")}
        proposed, _ = validate_variant_inventory(self.stage, parents)
        paths = {"/" + name[:-5] for name in parents}
        self.approval.write_text(json.dumps({"version": 1, "migrations": self.moves}))
        self.catalog.write_text(json.dumps(sorted(paths)))
        return review_variant_migrations(self.live, self.stage, scan_variants(self.live, public=True), proposed,
                                         self.approval if approval else None, self.catalog if catalog else None, paths)

    def test_exact_migration_and_independent_new_product(self):
        self.assertEqual(self.check()[0]["to"], self.new)
        snapshot(self.stage, ADDED, ADDED_UUID, "417", 312)
        self.assertEqual(len(self.check()), 1)

    def test_multiple_migrations(self):
        old = snapshot(self.live, "old-other", ADDED_UUID, "417", 312)
        new = snapshot(self.stage, "new-other", ADDED_UUID, "417", 312)
        self.moves.append({"from": old, "to": new, "product_uuid": ADDED_UUID, "variant_id": "417"})
        self.assertEqual(len(self.check()), 2)

    def test_missing_catalog_or_approval_and_wrong_approvals(self):
        with self.assertRaisesRegex(ValueError, "requires a current"): self.check(approval=False)
        with self.assertRaisesRegex(ValueError, "requires --reviewed-catalog"): self.check(catalog=False)
        exact = deepcopy(self.moves)
        for moves in ([], exact * 2, [dict(exact[0], variant_id="417")], [dict(exact[0], product_uuid=ADDED_UUID)]):
            self.moves = moves
            with self.assertRaisesRegex(ValueError, "differs from exact"): self.check()

    def test_missing_or_substituted_variant(self):
        (self.stage / self.new).unlink()
        with self.assertRaisesRegex(ValueError, "inventory differs"): self.check()
        snapshot(self.stage, NEW, variant="417")
        with self.assertRaisesRegex(ValueError, "replacement missing"): self.check()

    def test_embedded_parent_and_selected_variant(self):
        file = self.live / self.old
        original = file.read_text()
        for text in (original.replace(UUID + '"', ADDED_UUID + '"'), original.replace("variant=239", "variant=417")):
            file.write_text(text)
            with self.assertRaisesRegex(ValueError, "identity mismatch|selected variant mismatch"): self.check()
        file.write_text(original)
        snapshot(self.stage, NEW, product_id=312)
        with self.assertRaisesRegex(ValueError, "Cross-product"): self.check()

    def test_duplicate_unsafe_and_unchanged(self):
        duplicate = snapshot(self.stage, "ambiguous")
        with self.assertRaisesRegex(ValueError, "Ambiguous"): self.check()
        (self.stage / duplicate).unlink()
        (self.stage / "product" / (Path(duplicate).parent.name + ".html")).unlink()
        (self.live / self.old).chmod(0o600)
        with self.assertRaisesRegex(ValueError, "permissions"): self.check()
        (self.live / self.old).unlink()
        (self.live / self.old).symlink_to(self.stage / self.new)
        with self.assertRaisesRegex(ValueError, "Unsafe"): self.check()
        self.assertEqual(review_variant_migrations(self.stage, self.stage, {self.new}, {self.new}, None, None, set()), [])
        with self.assertRaisesRegex(ValueError, "requires a current"):
            review_variant_migrations(self.stage, self.stage, {self.new}, {self.new}, self.approval, self.catalog, set())
