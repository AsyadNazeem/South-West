"""Exercise selective Customer activation and rollback with disposable files."""
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from customer_live_transaction import Release, deployment_guard, digest, seal, transact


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

    def stage_variant_migration(self):
        uuid = "b3bb57e9-3193-4fd0-98f0-a54f727067c7"
        old = f"product-variants/old-monitor-{uuid}/239.html"
        new = f"product-variants/new-monitor-{uuid}/239.html"
        self.put("backup/" + old, "old variant")
        self.put("payload/" + new, "new variant")
        previous = self.live / old
        previous.parent.mkdir(parents=True)
        previous.write_bytes(b"old variant")
        previous.chmod(0o644)
        self.before[old] = digest(self.job / "backup" / old)
        self.after[new] = digest(self.job / "payload" / new)
        self.manifests()
        inventory = json.loads((self.job / "inventory.json").read_text())
        inventory["retire_variant_snapshots"] = [old]
        inventory["variant_migrations"] = [{"from": old, "to": new,
                                             "before_sha256": self.before[old]}]
        self.put("inventory.json", json.dumps(inventory))
        return previous, self.live / new

    def test_variant_retirement_rollback_restores_bytes_and_permissions(self):
        old, new = self.stage_variant_migration()
        self.run_transaction(True)
        self.assertFalse(old.exists())
        self.assertEqual(new.read_bytes(), b"new variant")
        self.run_transaction(False)
        self.assertFalse(new.exists())
        self.assertEqual(old.read_bytes(), b"old variant")
        self.assertEqual(old.stat().st_mode & 0o777, 0o644)

    def test_failure_after_variant_retirement_restores_previous_file(self):
        from customer_live_transaction import atomic_write
        old, new = self.stage_variant_migration()

        def fail_config(path, data, mode):
            if path.name == ".htaccess" and data == b"new config":
                self.assertFalse(old.exists())
                self.assertTrue(new.exists())
                raise OSError("interrupted after retirement")
            return atomic_write(path, data, mode)

        with patch("customer_live_transaction.atomic_write", fail_config):
            with self.assertRaisesRegex(OSError, "interrupted after retirement"):
                self.run_transaction(True)
        self.assertEqual(old.read_bytes(), b"old variant")
        self.assertFalse(new.exists())

    def test_customer_and_scheduled_publisher_share_lock(self):
        import fcntl
        old, new = self.stage_variant_migration()
        with (self.root / "publisher.lock").open("wb") as holder:
            fcntl.flock(holder, fcntl.LOCK_EX)
            with self.assertRaisesRegex(RuntimeError, "lock busy"):
                with deployment_guard(self.live, self.root / "refresh.lock", self.root / "publisher.lock",
                                      self.root / "recovery"):
                    self.run_transaction(True)
        self.assertTrue(old.is_file())
        self.assertFalse(new.exists())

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
