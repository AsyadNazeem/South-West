"""Automated tests for strict hosting configuration merging."""

import hashlib
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

TOOLS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(TOOLS))

import hosting_config

from hosting_config import (
    merge_hosting_config,
    REVIEWED_LEGACY,
    PHP_BEGIN,
    PHP_END,
)

CANDIDATE = (
    TOOLS.parent / "public/.htaccess"
).read_bytes()

HANDLER = b"\n".join([
    PHP_BEGIN,
    b'# Set the "ea-php84" package as the default PHP language.',
    b"<IfModule mime_module>",
    b"  AddHandler application/x-httpd-ea-php84___lsphp .php .php8 .phtml",
    b"</IfModule>",
    PHP_END,
    b"",
])

LIVE = REVIEWED_LEGACY.rstrip() + b"\n\n" + HANDLER


class HostingConfigTests(unittest.TestCase):

    def test_cpanel_error_document_preserved(self):
        block = (
            b"<Files 403.shtml>\n"
            b"order allow,deny\n"
            b"allow from all\n"
            b"</Files>"
        )

        live = (
            REVIEWED_LEGACY.rstrip()
            + b"\n\n"
            + block
            + b"\n\n"
            + HANDLER
        )

        merged = merge_hosting_config(live, CANDIDATE)

        self.assertEqual(
            merged,
            CANDIDATE + b"\n" + block + b"\n\n" + HANDLER,
        )

        self.assertEqual(merged.count(block), 1)

    def test_cpanel_error_document_handler_preserved(self):
        block = (
            b"<Files 403.shtml>\n"
            b"order allow,deny\n"
            b"allow from all\n"
            b"</Files>"
        )

        live = (
            REVIEWED_LEGACY.rstrip()
            + b"\n\n"
            + block
            + b"\n\n"
            + HANDLER
        )

        merged = merge_hosting_config(live, CANDIDATE)

        self.assertTrue(merged.endswith(HANDLER))
        self.assertEqual(merged.count(HANDLER), 1)

    def test_modified_cpanel_error_document_rejected(self):
        block = (
            b"<Files 403.shtml>\n"
            b"order allow,deny\n"
            b"deny from all\n"
            b"</Files>"
        )

        live = (
            REVIEWED_LEGACY.rstrip()
            + b"\n\n"
            + block
            + b"\n\n"
            + HANDLER
        )

        with self.assertRaises(ValueError):
            merge_hosting_config(live, CANDIDATE)

    def test_duplicate_cpanel_error_document_rejected(self):
        block = (
            b"<Files 403.shtml>\n"
            b"order allow,deny\n"
            b"allow from all\n"
            b"</Files>"
        )

        live = (
            REVIEWED_LEGACY.rstrip()
            + b"\n\n"
            + block
            + b"\n\n"
            + block
            + b"\n\n"
            + HANDLER
        )

        with self.assertRaises(ValueError):
            merge_hosting_config(live, CANDIDATE)


    def test_documented_hotfixes_preserve_approved_host_tail(self):
        baseline = b"\n".join([
            b"Options -MultiViews",
            hosting_config.OPAQUE_ROUTE_START + b"register)/+$ https://southwest.lk%1 [R=301,END,NE]",
            hosting_config.PAYMENT_BASE,
            hosting_config.COMBO_BASE,
            b"",
        ])
        hotfix = baseline.replace(hosting_config.OPAQUE_ROUTE_START, hosting_config.OPAQUE_ROUTE_LIVE)
        hotfix = hotfix.replace(hosting_config.PAYMENT_BASE, hosting_config.PAYMENT_SEPARATE)
        hotfix = hotfix.replace(hosting_config.COMBO_BASE, hosting_config.COMBO_LIVE)
        error = b"<Files 403.shtml>\r\norder allow,deny\r\nallow from all\r\n</Files>\r\n\r\n"
        tail = error + HANDLER.replace(b"\n", b"\r\n")
        live = hotfix.replace(b"\n", b"\r\n") + b"\r\n" + tail
        with patch.object(hosting_config, "REVIEWED_COMBINED_STOREFRONT_SHA256", hashlib.sha256(baseline).hexdigest()):
            self.assertEqual(merge_hosting_config(live, CANDIDATE), CANDIDATE + b"\n" + tail)
            for drift in (live.replace(b"[END]", b"[L]", 1), b"Options +Indexes\n" + live,
                          live.replace(b"allow from all", b"deny from all")):
                with self.assertRaisesRegex(ValueError, "operator review"):
                    merge_hosting_config(drift, CANDIDATE)

    def test_exact_cpanel_production_policy_reconciles_once(self):
        live = (TOOLS / "tests/fixtures/cpanel-combo-live.htaccess").read_bytes()
        self.assertEqual(hashlib.sha256(live).hexdigest(),
                         "d35464edd11185505faa0e0ae403e4defe318648f0020e7b7ba1673d0cd4728d")
        merged = merge_hosting_config(live, CANDIDATE)
        error_start = live.index(hosting_config.ERROR_DOCUMENT)
        handler_start = live.index(PHP_BEGIN)
        expected_tail = live[error_start:live.index(b"# South West combo-offer indexing policy")] + live[handler_start:]
        self.assertEqual(merged, CANDIDATE + b"\n" + expected_tail)
        self.assertEqual(merged.count(hosting_config.COMBO_CONDITION), 1)
        self.assertEqual(merged.count(hosting_config.COMBO_HEADERS), 1)
        self.assertEqual(hashlib.sha256(merged).hexdigest(),
                         "fa354122c7a44420a4a1eaf2788171b25400169ce72a38f7957a132b83cebdcf")
        self.assertEqual(merge_hosting_config(merged, CANDIDATE), merged)

    def test_exact_cpanel_layout_rejects_policy_and_route_drift(self):
        live = (TOOLS / "tests/fixtures/cpanel-combo-live.htaccess").read_bytes()
        tail = hosting_config.LIVE_COMBO_POLICY
        for variant in (
            live.replace(b"^/combo-offers(/|[?]|$)", b"^/"),
            live.replace(b'X-Robots-Tag "noindex, follow"', b'X-Robots-Tag "index, follow"'),
            live.replace(tail, tail + b"\n\n" + tail),
            live.replace(tail + b"\n\n", b"").replace(hosting_config.ERROR_DOCUMENT, tail + b"\n\n" + hosting_config.ERROR_DOCUMENT),
            live.replace(b"RewriteRule ^payment-result/?$", b"RewriteRule ^payment-result/+$"),
            live.replace(b"RewriteBase /", b"RewriteBase /foreign"),
            CANDIDATE + b"\n" + live[live.index(hosting_config.ERROR_DOCUMENT):],
        ):
            with self.subTest(digest=hashlib.sha256(variant).hexdigest()):
                with self.assertRaisesRegex(ValueError, "operator review"):
                    merge_hosting_config(variant, CANDIDATE)

    def test_valid_merge(self):
        self.assertEqual(
            merge_hosting_config(LIVE, CANDIDATE),
            CANDIDATE + b"\n" + HANDLER,
        )

    def test_current_deployed_configuration(self):
        live = CANDIDATE + b"\n" + HANDLER

        self.assertEqual(
            merge_hosting_config(live, CANDIDATE),
            live,
        )

    def test_modified_deployed_configuration_rejected(self):
        live = CANDIDATE + b"\n" + HANDLER

        modified = live.replace(
            b"RewriteEngine On",
            b"RewriteEngine Off",
        )

        with self.assertRaises(ValueError):
            merge_hosting_config(modified, CANDIDATE)

    def test_product_routes_resolve_before_any_snapshot_can_be_served(self):
        self.assertIn(
            b"RewriteRule ^product(?:/|$) product-route.php [END,NC]",
            CANDIDATE,
        )

        self.assertNotIn(
            b"product/$1.html [END]",
            CANDIDATE,
        )

    def test_handler_preserved_exactly(self):
        merged = merge_hosting_config(LIVE, CANDIDATE)
        self.assertEqual(
            merged[merged.index(PHP_BEGIN):],
            HANDLER,
        )

    def test_single_handler_block(self):
        merged = merge_hosting_config(LIVE, CANDIDATE)
        self.assertEqual(merged.count(PHP_BEGIN), 1)
        self.assertEqual(merged.count(PHP_END), 1)

    def test_test_application_protected(self):
        merged = merge_hosting_config(LIVE, CANDIDATE)
        self.assertIn(
            rb"node26-test\.southwest\.lk",
            merged,
        )

    def test_production_style_comment(self):
        live = LIVE.replace(
            b'# Set the "ea-php84" package as the default PHP language.',
            '# Set the “ea-php84” package as the default “PHP” programming language.'.encode(),
        )
        merged = merge_hosting_config(live, CANDIDATE)
        self.assertEqual(
            merged[merged.index(PHP_BEGIN):],
            live[live.index(PHP_BEGIN):],
        )

    def test_unsafe_live_configurations(self):
        cases = {
            "missing handler": REVIEWED_LEGACY,
            "duplicate handler": LIVE + HANDLER,
            "missing end marker": LIVE.replace(PHP_END, b""),
            "missing begin marker": LIVE.replace(PHP_BEGIN, b""),
            "unknown prefix directive": b"Options +Indexes\n" + LIVE,
            "unknown suffix directive": LIVE + b"Options +Indexes\n",
            "changed legacy rules": LIVE.replace(
                b"RewriteEngine On", b"RewriteEngine Off"
            ),
            "unexpected PHP version": LIVE.replace(
                b"ea-php84", b"ea-php85"
            ),
            "malformed module": LIVE.replace(
                b"<IfModule mime_module>", b"<IfModule unknown_module>"
            ),
            "extra handler directive": LIVE.replace(
                PHP_END, b"Options +Indexes\n" + PHP_END
            ),
            "null byte": LIVE + b"\x00",
            "empty live configuration": b"",
            "incorrect marker order": (
                REVIEWED_LEGACY + PHP_END + b"\n" + PHP_BEGIN
            ),
        }

        for name, live in cases.items():
            with self.subTest(name=name):
                with self.assertRaises(ValueError):
                    merge_hosting_config(live, CANDIDATE)

    def test_unsafe_candidate_configurations(self):
        cases = {
            "duplicate PHP handler": CANDIDATE + HANDLER,
            "unexpected handler": (
                CANDIDATE + b"AddHandler unexpected .html\n"
            ),
            "missing 404 configuration": CANDIDATE.replace(
                b"ErrorDocument 404 /404.html", b""
            ),
            "missing final newline": CANDIDATE.rstrip(),
            "unexpected directive": CANDIDATE + b"Options +Indexes\n",
            "modified redirect": CANDIDATE.replace(
                b"https://southwest.lk/shop",
                b"https://example.com/shop",
            ),
            "removed application protection": CANDIDATE.replace(
                rb"node26-test\.southwest\.lk|", b""
            ),
            "null byte": CANDIDATE + b"\x00",
            "empty candidate": b"",
        }

        for name, candidate in cases.items():
            with self.subTest(name=name):
                with self.assertRaises(ValueError):
                    merge_hosting_config(LIVE, candidate)

    def test_invalid_input_types(self):
        for live, candidate in [
            (None, CANDIDATE),
            (LIVE, None),
            (LIVE.decode(), CANDIDATE),
            (LIVE, CANDIDATE.decode()),
        ]:
            with self.subTest(live_type=type(live), candidate_type=type(candidate)):
                with self.assertRaises(ValueError):
                    merge_hosting_config(live, candidate)


if __name__ == "__main__":
    unittest.main()
