from pathlib import Path
from contextlib import contextmanager, redirect_stdout
import tempfile
import subprocess
import unittest
import fcntl
import io
import os
import sys

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
sys.path.insert(0, str(SCRIPTS))

from customer_deployment_guard import deployment_guard

from product_seo_recovery import (
    PublicationTransaction,
    atomic_write,
    recover_pending
)


class CustomerDeploymentGuardTests(unittest.TestCase):

    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)

        self.root = Path(self.temporary.name).resolve()

        self.live = self.root / "simulated-live"
        self.live.mkdir()

        self.products = self.live / "product"
        self.products.mkdir()

        self.refresh_lock = self.root / "refresh.lock"
        self.publisher_lock = self.root / "publisher.lock"
        self.recovery = self.root / "private-recovery"

        self.product = self.products / (
            "test-product-"
            "123e4567-e89b-12d3-a456-426614174000.html"
        )

        self.product.write_bytes(b"original product")
        self.product.chmod(0o644)

        self.output = redirect_stdout(io.StringIO())
        self.output.__enter__()
        self.addCleanup(
            self.output.__exit__, None, None, None
        )

    def guard(self, **overrides):
        arguments = {
            "live": self.live,
            "refresh_lock": self.refresh_lock,
            "publisher_lock": self.publisher_lock,
            "recovery_root": self.recovery
        }

        arguments.update(overrides)

        return deployment_guard(**arguments)

    @contextmanager
    def held_lock(self, path):
        code = """
import fcntl
import os
import sys

fd = os.open(
    sys.argv[1],
    os.O_CREAT | os.O_RDWR,
    0o600
)

fcntl.flock(fd, fcntl.LOCK_EX)
print("READY", flush=True)
sys.stdin.read()
os.close(fd)
"""

        process = subprocess.Popen(
            [sys.executable, "-u", "-c", code, str(path)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True
        )

        try:
            self.assertEqual(
                process.stdout.readline().strip(),
                "READY"
            )

            yield

        finally:
            process.stdin.close()

            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()

            process.stdout.close()
            process.stderr.close()

    def prepare(self):
        return PublicationTransaction.prepare(
            self.live,
            self.recovery,
            [],
            [(self.product, b"updated product")]
        )

    def assert_blocked(self, message, **overrides):
        with self.assertRaisesRegex(RuntimeError, message):
            with self.guard(**overrides):
                self.fail("Unsafe deployment was allowed")

    def test_01_normal_acquisition(self):
        with self.guard():
            self.assertTrue(self.refresh_lock.is_file())
            self.assertTrue(self.publisher_lock.is_file())

    def test_02_refresh_process_blocks_deployment(self):
        with self.held_lock(self.refresh_lock):
            self.assert_blocked("Deployment lock busy")

    def test_03_publisher_process_blocks_deployment(self):
        with self.held_lock(self.publisher_lock):
            self.assert_blocked("Deployment lock busy")

    def test_04_second_deployment_blocked(self):
        with self.guard():
            self.assert_blocked("Deployment lock busy")

    def test_05_refresh_lock_held_during_guard(self):
        with self.guard():
            self.assert_external_lock_blocked(
                self.refresh_lock
            )

    def test_06_publisher_lock_held_during_guard(self):
        with self.guard():
            self.assert_external_lock_blocked(
                self.publisher_lock
            )

    def assert_external_lock_blocked(self, path):
        code = """
import fcntl
import os
import sys

fd = os.open(sys.argv[1], os.O_RDWR)

try:
    fcntl.flock(
        fd,
        fcntl.LOCK_EX | fcntl.LOCK_NB
    )
except BlockingIOError:
    sys.exit(10)
finally:
    os.close(fd)

sys.exit(0)
"""

        result = subprocess.run(
            [sys.executable, "-c", code, str(path)],
            timeout=10
        )

        self.assertEqual(result.returncode, 10)

    def test_07_locks_released_after_success(self):
        with self.guard():
            pass

        with self.guard():
            pass

    def test_08_locks_released_after_exception(self):
        with self.assertRaisesRegex(
            ValueError, "activation failed"
        ):
            with self.guard():
                raise ValueError("activation failed")

        with self.guard():
            pass

    def test_09_first_lock_released_if_second_busy(self):
        with self.held_lock(self.publisher_lock):
            self.assert_blocked("Deployment lock busy")

            with self.held_lock(self.refresh_lock):
                pass

        with self.guard():
            pass

    def test_10_prepared_transaction_blocks_deployment(self):
        self.prepare()

        self.assert_blocked(
            "Incomplete SEO transaction blocks deployment"
        )

        self.assertEqual(
            self.product.read_bytes(),
            b"original product"
        )

    def test_11_interrupted_publication_blocks_deployment(self):
        transaction = self.prepare()
        transaction.begin()

        atomic_write(
            self.product,
            b"updated product",
            mode=0o644
        )

        self.assert_blocked(
            "Incomplete SEO transaction blocks deployment"
        )

        self.assertEqual(
            self.product.read_bytes(),
            b"updated product"
        )

    def test_12_deployment_allowed_after_recovery(self):
        transaction = self.prepare()
        transaction.begin()

        atomic_write(
            self.product,
            b"updated product",
            mode=0o644
        )

        self.assertEqual(
            recover_pending(self.live, self.recovery),
            1
        )

        with self.guard():
            self.assertEqual(
                self.product.read_bytes(),
                b"original product"
            )

    def test_13_committed_transaction_allowed(self):
        transaction = self.prepare()
        transaction.begin()

        atomic_write(
            self.product,
            b"updated product",
            mode=0o644
        )

        transaction.commit()

        with self.guard():
            self.assertEqual(
                self.product.read_bytes(),
                b"updated product"
            )

    def test_14_pending_rejection_releases_locks(self):
        self.prepare()

        self.assert_blocked(
            "Incomplete SEO transaction blocks deployment"
        )

        with self.held_lock(self.refresh_lock):
            with self.held_lock(self.publisher_lock):
                pass

    def test_15_corrupt_manifest_blocks_deployment(self):
        transaction = self.prepare()

        transaction.manifest_path.write_text(
            "invalid json"
        )

        with self.assertRaises(ValueError):
            with self.guard():
                self.fail("Invalid manifest accepted")

    def test_16_same_lock_rejected(self):
        self.assert_blocked(
            "Deployment locks must be distinct",
            publisher_lock=self.refresh_lock
        )

    def test_17_lock_inside_live_rejected(self):
        self.assert_blocked(
            "Lock must be outside",
            refresh_lock=self.live / "unsafe.lock"
        )

    def test_18_lock_inside_recovery_rejected(self):
        self.recovery.mkdir(mode=0o700)

        self.assert_blocked(
            "Lock must be outside",
            publisher_lock=self.recovery / "unsafe.lock"
        )

    def test_19_recovery_inside_live_rejected(self):
        self.assert_blocked(
            "Recovery directory overlaps",
            recovery_root=self.live / "recovery"
        )

    def test_20_recovery_ancestor_rejected(self):
        self.assert_blocked(
            "Recovery directory overlaps",
            recovery_root=self.root
        )

    def test_21_lock_symlink_rejected(self):
        original = self.root / "original.lock"
        original.touch()

        self.refresh_lock.symlink_to(original)

        self.assert_blocked(
            "Unsafe deployment lock symlink"
        )

    def test_22_recovery_symlink_rejected(self):
        original = self.root / "original-recovery"
        original.mkdir(mode=0o700)

        self.recovery.symlink_to(
            original,
            target_is_directory=True
        )

        self.assert_blocked(
            "Unsafe recovery directory symlink"
        )

    def test_23_live_symlink_rejected(self):
        alias = self.root / "live-alias"

        alias.symlink_to(
            self.live,
            target_is_directory=True
        )

        self.assert_blocked(
            "Unsafe live website directory",
            live=alias
        )

    def test_24_hardlinked_lock_rejected(self):
        original = self.root / "original.lock"
        original.touch()

        os.link(original, self.refresh_lock)

        self.assert_blocked(
            "Unsafe deployment lock file"
        )

    def test_25_missing_lock_parent_rejected(self):
        self.assert_blocked(
            "Lock parent directory missing",
            refresh_lock=self.root / "missing" / "lock"
        )

    def test_26_guard_preserves_product_content(self):
        before = self.product.read_bytes()
        metadata = self.product.stat()

        with self.guard():
            pass

        self.assertEqual(
            self.product.read_bytes(), before
        )

        self.assertEqual(
            self.product.stat().st_mtime_ns,
            metadata.st_mtime_ns
        )

    def test_27_guard_does_not_create_recovery_directory(self):
        with self.guard():
            self.assertFalse(self.recovery.exists())

        self.assertFalse(self.recovery.exists())


if __name__ == "__main__":
    unittest.main(verbosity=2)
