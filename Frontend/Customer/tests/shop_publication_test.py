import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
from product_seo_recovery import PublicationTransaction, recover_pending


class ShopRecovery(unittest.TestCase):
    def test_rollback_added_changed_and_retired_listings(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            live = root/"live"
            (live/"product").mkdir(parents=True)
            (live/"app-shell.html").write_bytes(b"shell")
            first, added, old = (live/name for name in ("shop.html","shop-page-2.html","shop-page-3.html"))
            first.write_bytes(b"before")
            old.write_bytes(b"retired")
            tx = PublicationTransaction.prepare(live,root/"recovery",[(added,b"new")],[(first,b"after")],[(old,b"")])
            tx.bind_frontend_identity()
            tx.begin()
            added.write_bytes(b"new")
            first.write_bytes(b"after")
            old.unlink()
            self.assertEqual(recover_pending(live, root/"recovery"), 1)
            self.assertEqual(first.read_bytes(), b"before")
            self.assertEqual(old.read_bytes(), b"retired")
            self.assertFalse(added.exists())

    def test_only_owned_numbered_files_can_be_retired(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            live = root/"live"
            (live/"product").mkdir(parents=True)
            for i, name in enumerate(("shop.html","shop-page-1.html","shop-page-5001.html","shop-filtered.html",".htaccess","admin/shop-page-2.html")):
                with self.subTest(name=name), self.assertRaises(RuntimeError):
                    PublicationTransaction.prepare(live,root/str(i),[],[],[(live/name,b"")])

class CatalogCompleteness(unittest.TestCase):
    def test_premature_terminal_page_and_replacements_require_independent_evidence(self):
        from catalog_completeness import check_catalog_replacement
        import json
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "shop-page-2.html").write_text('<a href="/product/old">Old</a>')
            (root / "sitemap.xml").write_text('<urlset><url><loc>https://southwest.lk/product/other</loc></url></urlset>')
            proposed = {"/product/new", "/product/other"}
            with self.assertRaisesRegex(ValueError, "previously published"):
                check_catalog_replacement(root, proposed)
            review = root / "review.json"
            review.write_text(json.dumps(["/product/new"]))
            with self.assertRaisesRegex(ValueError, "differs"):
                check_catalog_replacement(root, proposed, review)
            review.write_text(json.dumps(sorted(proposed)))
            check_catalog_replacement(root, proposed, review)
            check_catalog_replacement(root, proposed | {"/product/old"})
