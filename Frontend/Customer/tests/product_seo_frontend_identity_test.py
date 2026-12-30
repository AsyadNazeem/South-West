from pathlib import Path
from contextlib import redirect_stdout
import hashlib
import tempfile
import subprocess
import unittest
import json
import io
import sys

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
sys.path.insert(0, str(SCRIPTS))

from product_seo_recovery import (
    PublicationTransaction,
    atomic_write,
    recover_pending
)

from customer_deployment_guard import deployment_guard


class FrontendIdentityTests(unittest.TestCase):

    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)

        self.root = Path(temporary.name).resolve()
        self.live = self.root / "live"
        self.live.mkdir()

        self.products = self.live / "product"
        self.products.mkdir()

        self.recovery = self.root / "recovery"
        self.publisher_lock = self.root / "publisher.lock"
        self.refresh_lock = self.root / "refresh.lock"

        self.shell = self.live / "app-shell.html"
        self.shell.write_bytes(b"original frontend shell")

        self.product = self.products / (
            "existing-product-"
            "123e4567-e89b-12d3-a456-426614174000.html"
        )

        self.new_product = self.products / (
            "new-product-"
            "123e4567-e89b-12d3-a456-426614174001.html"
        )

        self.product.write_bytes(b"original product")
        self.product.chmod(0o644)

        output = redirect_stdout(io.StringIO())
        output.__enter__()

        self.addCleanup(
            output.__exit__, None, None, None
        )

    def prepare(self, bind=True):
        transaction = PublicationTransaction.prepare(
            self.live,
            self.recovery,
            [(self.new_product, b"new product")],
            [(self.product, b"updated product")]
        )

        if bind:
            transaction.bind_frontend_identity()

        return transaction

    def interrupted(self, bind=True):
        transaction = self.prepare(bind=bind)
        transaction.begin()

        atomic_write(
            self.product,
            b"updated product",
            mode=0o644
        )

        atomic_write(
            self.new_product,
            b"new product",
            mode=0o644
        )

        return transaction

    def recover_cli(self):
        return subprocess.run(
            [
                sys.executable,
                "-B",
                str(SCRIPTS / "refresh-product-seo.py"),
                "--live", str(self.live),
                "--recovery-root", str(self.recovery),
                "--lock", str(self.publisher_lock),
                "--recover-only"
            ],
            capture_output=True,
            text=True,
            timeout=30
        )

    def manifest(self, transaction):
        return json.loads(
            transaction.manifest_path.read_text()
        )

    def website_state(self):
        return {
            str(path.relative_to(self.live)): (
                path.read_bytes(),
                path.stat().st_mode,
                path.stat().st_mtime_ns
            )
            for path in self.live.rglob("*")
            if path.is_file()
        }

    def assert_recovery_blocked(
        self, transaction, message
    ):
        before = self.website_state()
        manifest_before = transaction.manifest_path.read_bytes()

        result = self.recover_cli()

        self.assertNotEqual(result.returncode, 0)

        self.assertIn(
            message,
            result.stdout + result.stderr
        )

        self.assertEqual(
            self.website_state(), before
        )

        self.assertEqual(
            transaction.manifest_path.read_bytes(),
            manifest_before
        )

    def assert_restored(self):
        self.assertEqual(
            self.product.read_bytes(),
            b"original product"
        )

        self.assertFalse(self.new_product.exists())

    def test_01_identity_persisted(self):
        transaction = self.prepare()

        expected = hashlib.sha256(
            self.shell.read_bytes()
        ).hexdigest()

        self.assertEqual(
            self.manifest(transaction)[
                "frontend_shell_sha256"
            ],
            expected
        )

    def test_02_unchanged_identity_accepted(self):
        transaction = self.prepare()
        transaction.verify_frontend_identity()

    def test_03_changed_identity_rejected(self):
        transaction = self.prepare()
        self.shell.write_bytes(b"new frontend")

        with self.assertRaisesRegex(
            RuntimeError, "Frontend changed"
        ):
            transaction.verify_frontend_identity()

    def test_04_missing_shell_rejected(self):
        transaction = self.prepare()
        self.shell.unlink()

        with self.assertRaisesRegex(
            RuntimeError, "Frontend shell missing"
        ):
            transaction.verify_frontend_identity()

    def test_05_shell_symlink_rejected(self):
        transaction = self.prepare()

        external = self.root / "external-shell"
        external.write_bytes(self.shell.read_bytes())

        self.shell.unlink()
        self.shell.symlink_to(external)

        with self.assertRaisesRegex(
            RuntimeError, "Frontend shell missing"
        ):
            transaction.verify_frontend_identity()

    def test_06_invalid_checksum_rejected(self):
        transaction = self.prepare()

        transaction.manifest[
            "frontend_shell_sha256"
        ] = "invalid-checksum"

        transaction.save()

        with self.assertRaisesRegex(
            RuntimeError, "Missing or invalid frontend identity"
        ):
            transaction.verify_frontend_identity()

    def test_07_binding_requires_prepared_state(self):
        transaction = self.interrupted()

        with self.assertRaisesRegex(
            RuntimeError, "before publication"
        ):
            transaction.bind_frontend_identity()

    def test_08_valid_cli_recovery(self):
        transaction = self.interrupted()
        result = self.recover_cli()

        self.assertEqual(
            result.returncode,
            0,
            result.stdout + result.stderr
        )

        self.assertIn(
            "Recovered transactions: 1",
            result.stdout
        )

        self.assert_restored()

        self.assertEqual(
            self.manifest(transaction)["state"],
            "rolled_back"
        )

    def test_09_changed_shell_blocks_cli_recovery(self):
        transaction = self.interrupted()
        self.shell.write_bytes(b"new frontend")

        self.assert_recovery_blocked(
            transaction, "Frontend changed"
        )

    def test_10_missing_shell_blocks_cli_recovery(self):
        transaction = self.interrupted()
        self.shell.unlink()

        self.assert_recovery_blocked(
            transaction, "Frontend shell missing"
        )

    def test_11_missing_identity_blocks_cli_recovery(self):
        transaction = self.interrupted(bind=False)

        self.assert_recovery_blocked(
            transaction,
            "Missing or invalid frontend identity"
        )

    def test_12_invalid_identity_blocks_cli_recovery(self):
        transaction = self.interrupted()

        transaction.manifest[
            "frontend_shell_sha256"
        ] = "invalid"

        transaction.save()

        self.assert_recovery_blocked(
            transaction,
            "Missing or invalid frontend identity"
        )

    def test_13_direct_rollback_checks_identity(self):
        transaction = self.interrupted()
        self.shell.write_bytes(b"new frontend")

        before = self.website_state()

        with self.assertRaisesRegex(
            RuntimeError, "Frontend changed"
        ):
            transaction.rollback()

        self.assertEqual(
            self.website_state(), before
        )

        self.assertEqual(
            self.manifest(transaction)["state"],
            "publishing"
        )

    def test_14_rolling_back_checks_identity(self):
        transaction = self.interrupted()

        transaction.manifest["state"] = "rolling_back"
        transaction.save()

        self.shell.write_bytes(b"new frontend")

        self.assert_recovery_blocked(
            transaction, "Frontend changed"
        )

    def test_15_prepared_transaction_abandoned(self):
        transaction = self.prepare()
        before = self.website_state()

        result = self.recover_cli()

        self.assertEqual(
            result.returncode, 0,
            result.stdout + result.stderr
        )

        self.assertEqual(
            self.website_state(), before
        )

        self.assertEqual(
            self.manifest(transaction)["state"],
            "abandoned"
        )

    def test_16_prepared_external_changes_preserved(self):
        transaction = self.prepare()

        self.product.write_bytes(
            b"external product modification"
        )

        self.product.chmod(0o600)
        self.new_product.write_bytes(b"external new product")
        self.shell.write_bytes(b"new frontend")

        before = self.website_state()

        result = self.recover_cli()

        self.assertEqual(
            result.returncode, 0,
            result.stdout + result.stderr
        )

        self.assertEqual(
            self.website_state(), before
        )

        self.assertEqual(
            self.manifest(transaction)["state"],
            "abandoned"
        )

    def test_17_committed_transaction_untouched(self):
        transaction = self.interrupted()
        transaction.commit()

        self.shell.write_bytes(b"new frontend")

        before = self.website_state()
        manifest_before = transaction.manifest_path.read_bytes()

        result = self.recover_cli()

        self.assertEqual(
            result.returncode, 0,
            result.stdout + result.stderr
        )

        self.assertIn(
            "Recovered transactions: 0",
            result.stdout
        )

        self.assertEqual(
            self.website_state(), before
        )

        self.assertEqual(
            transaction.manifest_path.read_bytes(),
            manifest_before
        )

    def test_18_repeated_recovery_safe(self):
        transaction = self.interrupted()

        first = self.recover_cli()

        self.assertEqual(
            first.returncode, 0,
            first.stdout + first.stderr
        )

        before = self.website_state()

        second = self.recover_cli()

        self.assertEqual(
            second.returncode, 0,
            second.stdout + second.stderr
        )

        self.assertIn(
            "Recovered transactions: 0",
            second.stdout
        )

        self.assertEqual(
            self.website_state(), before
        )

    def test_19_persisted_identity_used_for_rollback(self):
        transaction = self.interrupted()

        self.shell.write_bytes(b"new frontend")

        # Changing only the in-memory manifest must
        # not bypass the persisted recovery identity.

        transaction.manifest[
            "frontend_shell_sha256"
        ] = hashlib.sha256(
            self.shell.read_bytes()
        ).hexdigest()

        before = self.website_state()

        with self.assertRaisesRegex(
            RuntimeError, "Frontend changed"
        ):
            transaction.rollback()

        self.assertEqual(
            self.website_state(), before
        )

    def test_20_deployment_blocked_after_recovery_rejection(self):
        transaction = self.interrupted()
        self.shell.write_bytes(b"new frontend")

        self.assert_recovery_blocked(
            transaction, "Frontend changed"
        )

        with self.assertRaisesRegex(
            RuntimeError,
            "Incomplete SEO transaction blocks deployment"
        ):
            with deployment_guard(
                live=self.live,
                refresh_lock=self.refresh_lock,
                publisher_lock=self.publisher_lock,
                recovery_root=self.recovery
            ):
                self.fail("Unsafe deployment allowed")

    def test_21_prepared_transaction_without_identity(self):
        transaction = self.prepare(bind=False)

        before = self.website_state()

        result = self.recover_cli()

        self.assertEqual(
            result.returncode, 0,
            result.stdout + result.stderr
        )

        self.assertEqual(
            self.website_state(), before
        )

        self.assertEqual(
            self.manifest(transaction)["state"],
            "abandoned"
        )

    def test_22_deployment_allowed_after_valid_recovery(self):
        transaction = self.interrupted()

        result = self.recover_cli()

        self.assertEqual(
            result.returncode, 0,
            result.stdout + result.stderr
        )

        with deployment_guard(
            live=self.live,
            refresh_lock=self.refresh_lock,
            publisher_lock=self.publisher_lock,
            recovery_root=self.recovery
        ):
            self.assert_restored()

    def test_23_cli_recovery_rejects_symlink_shell(self):
        transaction = self.interrupted()

        external = self.root / "external-shell"
        external.write_bytes(self.shell.read_bytes())

        self.shell.unlink()
        self.shell.symlink_to(external)

        self.assert_recovery_blocked(
            transaction, "Frontend shell missing"
        )


if __name__ == "__main__":
    unittest.main(verbosity=2)
