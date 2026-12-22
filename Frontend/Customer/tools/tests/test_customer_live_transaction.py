"""Exercise selective Customer activation and rollback with disposable files."""
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from customer_live_transaction import Release, digest, seal, transact


class TransactionTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.job = self.root / "job"
        self.job.mkdir(mode=0o700)
        self.live = self.root / "public"
        self.live.mkdir()
        (self.root / "old").mkdir()
        (self.root / "new").mkdir()
        self.pointer = self.root / "current"
        self.pointer.symlink_to("old")
        (self.live / "feeds").mkdir()
        (self.live / "feeds/meta-products.csv").write_text("protected")
        self.put("backup/.htaccess", "old config")
        self.put("backup/index.html", "old index")
        self.put("merged.htaccess", "new config")
        self.put("payload/index.html", "new index")
        self.put("payload/assets/test-Abcdef01.js", "asset")
        (self.live / ".htaccess").write_text("old config")
        (self.live / "index.html").write_text("old index")
        self.put("READY", "ready")
        self.put("live-root", str(self.live))
        self.before = {name: digest(self.job / "backup" / name) for name in (".htaccess", "index.html")}
        self.after = {name: digest(self.job / "payload" / name) for name in ("index.html", "assets/test-Abcdef01.js")}
        self.host = {"live": self.before[".htaccess"], "merged": digest(self.job / "merged.htaccess")}
        self.manifests()

    def put(self, name, content):
        path = self.job / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content)

    def manifests(self):
        self.put("backup-sha256.json", json.dumps(self.before))
        self.put("payload-sha256.json", json.dumps(self.after))
        self.put("hosting-config-sha256.json", json.dumps(self.host))
        self.put("inventory.json", json.dumps({
            "live_config_sha256": self.host["live"], "merged_config_sha256": self.host["merged"],
            "retire_with_previous_tree": [], "obsolete_listing_files": [],
        }))

    def run_transaction(self, forward):
        release = Release(self.job, self.live, seal(self.job))
        transact(release, forward, self.pointer, "old", str(self.root / "new"))

    def test_activation_and_immediate_rollback(self):
        self.run_transaction(True)
        self.assertEqual((self.live / ".htaccess").read_text(), "new config")
        self.assertEqual((self.live / "assets").stat().st_mode & 0o777, 0o755)
        self.assertEqual(os.readlink(self.pointer), str(self.root / "new"))
        self.run_transaction(False)
        self.assertEqual((self.live / ".htaccess").read_text(), "old config")
        self.assertEqual((self.live / "index.html").read_text(), "old index")
        self.assertEqual(os.readlink(self.pointer), "old")
        self.assertFalse((self.live / "assets/test-Abcdef01.js").exists())
        self.assertEqual((self.live / "feeds/meta-products.csv").read_text(), "protected")

    def test_unknown_live_bytes_stop_before_writes(self):
        (self.live / "index.html").write_text("unexpected")
        with self.assertRaisesRegex(ValueError, "Unknown current bytes"):
            self.run_transaction(True)
        self.assertEqual((self.live / ".htaccess").read_text(), "old config")
        self.assertFalse((self.live / "assets").exists())

    def test_partial_activation_recovers_under_same_transaction(self):
        from customer_live_transaction import atomic_write

        def fail_config(path, data, mode):
            if path.name == ".htaccess" and data == b"new config":
                raise OSError("fixture installation failure")
            return atomic_write(path, data, mode)

        with patch("customer_live_transaction.atomic_write", fail_config):
            with self.assertRaisesRegex(OSError, "fixture installation failure"):
                self.run_transaction(True)
        self.assertEqual((self.live / "index.html").read_text(), "old index")
        self.assertEqual(os.readlink(self.pointer), "old")

    def test_protected_path_rejected_even_if_present_in_manifest(self):
        name = "feeds/meta-products.csv"
        self.put("payload/" + name, "bad candidate")
        self.after[name] = digest(self.job / "payload" / name)
        self.manifests()
        with self.assertRaisesRegex(ValueError, "Outside selective"):
            self.run_transaction(True)
        self.assertEqual((self.live / name).read_text(), "protected")
