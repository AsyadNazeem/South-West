import fcntl
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

SCRIPT = Path(__file__).with_name("meta-catalog-release-transaction.py")
SPEC = importlib.util.spec_from_file_location("release", SCRIPT)
release = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(release)


class TransactionTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        root = Path(folder.name).resolve()
        self.backend, self.job, self.lock, self.feed, self.state = (
            root / name for name in ("backend", "job", "cron.lock", "feed.csv", "state")
        )
        for path in (self.job / "package", self.job / "backup", self.backend):
            path.mkdir(parents=True)
        self.env = self.backend / ".env"
        self.env.write_bytes(b"KEEP=original\nMETA_CATALOG_MEDIA_FEED_PATH=/old/feed # preserve me\n")
        self.env.chmod(0o600)
        self.feed.write_bytes(b"live feed bytes")
        self.hash = hashlib.sha256(self.feed.read_bytes()).hexdigest()
        inventory = []
        for index, name in enumerate(release.FILES):
            live = self.backend / name
            candidate = self.job / "source/Backend" / name
            live.parent.mkdir(parents=True, exist_ok=True)
            candidate.parent.mkdir(parents=True, exist_ok=True)
            if index in (0, len(release.FILES) - 1):
                live.write_bytes(b"old " + name.encode())
            candidate.write_bytes(b"new " + name.encode())
            inventory.append(dict(path="Backend/" + name,
                                  before_sha256=release.digest(release.read(live, True)[0]),
                                  after_sha256=release.digest(candidate.read_bytes())))
        (self.job / "package/inventory.json").write_text(json.dumps(dict(baseline=release.BASE, files=inventory)))

    def args(self, mode):
        return [mode, *map(str, (self.backend, self.job, self.lock, self.feed, self.state)), self.hash]

    def run_command(self, mode, success=True):
        outcome = subprocess.run([sys.executable, SCRIPT, *self.args(mode)], capture_output=True)
        self.assertEqual(outcome.returncode == 0, success, outcome.stderr.decode())
        return outcome

    def test_waits_for_existing_flock_and_checks_before_image_after_lock(self):
        with self.lock.open("wb") as locked:
            fcntl.flock(locked, fcntl.LOCK_EX)
            proc = subprocess.Popen([sys.executable, SCRIPT, *self.args("install")], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            try:
                with self.assertRaises(subprocess.TimeoutExpired):
                    proc.wait(timeout=0.3)
                self.assertFalse((self.job / "backup/backend-transaction").exists())
                (self.backend / release.FILES[-1]).write_bytes(b"concurrent preflight drift")
            finally:
                fcntl.flock(locked, fcntl.LOCK_UN)
            _, errors = proc.communicate(timeout=5)
            self.assertNotEqual(proc.returncode, 0)
            self.assertIn(b"Live checksum mismatch", errors)
        self.assertFalse((self.job / "backup/backend-transaction").exists())

    def test_install_rollback_retains_unrelated_environment_edits(self):
        self.run_command("install")
        self.assertEqual((self.backend / release.FILES[-1]).read_bytes(), b"new " + release.FILES[-1].encode())
        self.run_command("activate")
        with self.env.open("ab") as handle:
            handle.write(b"LATER=preserve\n")
        self.run_command("rollback")
        self.assertEqual(self.env.read_bytes(), b"KEEP=original\nMETA_CATALOG_MEDIA_FEED_PATH=/old/feed # preserve me\nLATER=preserve\n")
        self.assertEqual((self.backend / release.FILES[-1]).read_bytes(), b"old " + release.FILES[-1].encode())
        self.assertFalse((self.backend / release.FILES[1]).exists())

    def test_corrupt_installed_code_disables_but_refuses_code_rollback(self):
        self.run_command("install")
        self.run_command("activate")
        (self.backend / release.FILES[1]).write_bytes(b"unknown change")
        outcome = self.run_command("rollback", False)
        self.assertIn(b"Unexpected installed bytes", outcome.stderr)
        self.assertIn(b"META_CATALOG_MEDIA_FEED_ENABLED=false", self.env.read_bytes())
        self.assertEqual((self.backend / release.FILES[1]).read_bytes(), b"unknown change")

    def test_partial_install_restores_before_images(self):
        original = release.replace
        order = []

        def interrupt(path, data, mode, expected):
            if path == self.backend / release.FILES[-1] and data.startswith(b"new "):
                self.assertEqual(order, list(release.FILES[:-1]))
                raise OSError("simulated final installation failure")
            if path.parent in {self.backend / "scripts", self.backend / "src/services"} and data and data.startswith(b"new "):
                order.append(str(path.relative_to(self.backend)))
            original(path, data, mode, expected)

        with patch.object(release, "replace", interrupt), patch.object(sys, "argv", [str(SCRIPT), *self.args("install")]):
            with self.assertRaisesRegex(OSError, "simulated"):
                release.main()
        self.assertFalse((self.backend / release.FILES[1]).exists())
        self.assertEqual((self.backend / release.FILES[0]).read_bytes(), b"old " + release.FILES[0].encode())
        self.assertEqual(self.env.read_bytes(), b"KEEP=original\nMETA_CATALOG_MEDIA_FEED_PATH=/old/feed # preserve me\n")
        self.assertTrue((self.job / "backup/backend-transaction/before.json").exists())


if __name__ == "__main__":
    unittest.main()
