from pathlib import Path
from contextlib import redirect_stdout
from unittest.mock import patch
import io
import json
import os
import stat
import sys
import tempfile
import unittest

sys.path.insert(
    0,
    str(Path(__file__).resolve().parents[1] / "scripts")
)

from product_seo_recovery import (
    PublicationTransaction,
    atomic_write,
    checksum,
    pending_transactions,
    recover_pending
)


class ProductSEORecoveryTests(unittest.TestCase):

    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)

        self.root = Path(temporary.name).resolve()
        self.live = self.root / "live"
        self.destination = self.live / "product"
        self.recovery = self.root / "recovery"

        self.destination.mkdir(parents=True)

        self.existing = self.destination / (
            "existing-product-"
            "123e4567-e89b-12d3-a456-426614174000.html"
        )

        self.new = self.destination / (
            "new-product-"
            "123e4567-e89b-12d3-a456-426614174001.html"
        )

        self.unrelated = self.live / "index.html"

        self.original = b"Original product snapshot"
        self.updated = b"Updated product snapshot"
        self.created = b"New product snapshot"

        self.existing.write_bytes(self.original)
        self.existing.chmod(0o640)

        self.unrelated.write_bytes(
            b"Unrelated website content"
        )

        output = redirect_stdout(io.StringIO())
        output.__enter__()
        self.addCleanup(
            output.__exit__, None, None, None
        )

    def prepare(self):
        return PublicationTransaction.prepare(
            self.live,
            self.recovery,
            [(self.new, self.created)],
            [(self.existing, self.updated)]
        )

    def publish_files(self):
        atomic_write(self.new, self.created)
        atomic_write(self.existing, self.updated)

    def assert_original_restored(self):
        self.assertEqual(
            self.existing.read_bytes(),
            self.original
        )

        self.assertFalse(self.new.exists())

        self.assertEqual(
            stat.S_IMODE(self.existing.stat().st_mode),
            0o640
        )

        self.assertEqual(
            self.unrelated.read_bytes(),
            b"Unrelated website content"
        )

    def test_01_original_backup_preserved(self):
        transaction = self.prepare()

        backup = (
            transaction.directory
            / "backup"
            / self.existing.name
        )

        self.assertEqual(
            backup.read_bytes(),
            self.original
        )

        self.assert_original_restored()

    def test_02_manifest_persisted(self):
        transaction = self.prepare()

        manifest = json.loads(
            transaction.manifest_path.read_text()
        )

        self.assertEqual(
            manifest["state"], "prepared"
        )

        self.assertEqual(
            manifest["live"], str(self.live)
        )

        self.assertEqual(
            len(manifest["entries"]), 2
        )

        entries = {
            entry["name"]: entry
            for entry in manifest["entries"]
        }

        existing = entries[self.existing.name]
        new = entries[self.new.name]

        self.assertEqual(
            existing["operation"], "changed"
        )

        self.assertEqual(
            existing["original_sha256"],
            checksum(self.original)
        )

        self.assertEqual(
            existing["published_sha256"],
            checksum(self.updated)
        )

        self.assertEqual(
            new["operation"], "new"
        )

    def test_03_private_permissions(self):
        transaction = self.prepare()

        backup = (
            transaction.directory
            / "backup"
            / self.existing.name
        )

        for directory in [
            self.recovery,
            transaction.directory,
            transaction.directory / "backup"
        ]:
            self.assertEqual(
                stat.S_IMODE(directory.stat().st_mode),
                0o700
            )

        for path in [
            transaction.manifest_path,
            backup
        ]:
            self.assertEqual(
                stat.S_IMODE(path.stat().st_mode),
                0o600
            )

    def test_04_successful_commit(self):
        transaction = self.prepare()
        transaction.begin()

        self.publish_files()

        transaction.commit()

        self.assertEqual(
            transaction.manifest["state"],
            "committed"
        )

        self.assertEqual(
            self.existing.read_bytes(),
            self.updated
        )

        self.assertEqual(
            self.new.read_bytes(),
            self.created
        )

        self.assertEqual(
            pending_transactions(
                self.live, self.recovery
            ),
            []
        )

    def test_05_partial_publication_rollback(self):
        transaction = self.prepare()
        transaction.begin()

        atomic_write(
            self.existing,
            self.updated
        )

        transaction.rollback()

        self.assert_original_restored()

        self.assertEqual(
            transaction.manifest["state"],
            "rolled_back"
        )

    def test_06_new_file_removed(self):
        transaction = self.prepare()
        transaction.begin()

        atomic_write(
            self.new,
            self.created
        )

        transaction.rollback()

        self.assert_original_restored()

    def test_07_full_publication_rollback(self):
        transaction = self.prepare()
        transaction.begin()

        self.publish_files()
        transaction.rollback()

        self.assert_original_restored()

    def test_08_repeated_rollback_safe(self):
        transaction = self.prepare()
        transaction.begin()

        self.publish_files()

        transaction.rollback()
        transaction.rollback()

        self.assert_original_restored()

        self.assertEqual(
            recover_pending(
                self.live, self.recovery
            ),
            0
        )

    def test_09_interrupted_publication_recovered(self):
        transaction = self.prepare()
        transaction.begin()

        self.publish_files()

        pending = pending_transactions(
            self.live,
            self.recovery
        )

        self.assertEqual(len(pending), 1)

        self.assertEqual(
            pending[0].manifest["state"],
            "publishing"
        )

        self.assertEqual(
            recover_pending(
                self.live, self.recovery
            ),
            1
        )

        self.assert_original_restored()

    def test_10_interrupted_preparation_abandoned(self):
        transaction = self.prepare()

        transaction.manifest["state"] = "preparing"
        transaction.save()

        self.assertEqual(
            recover_pending(
                self.live, self.recovery
            ),
            1
        )

        manifest = json.loads(
            transaction.manifest_path.read_text()
        )

        self.assertEqual(
            manifest["state"],
            "abandoned"
        )

        self.assert_original_restored()

    def test_11_corrupted_backup_rejected(self):
        transaction = self.prepare()
        transaction.begin()

        self.publish_files()

        backup = (
            transaction.directory
            / "backup"
            / self.existing.name
        )

        backup.write_bytes(b"Corrupted backup")

        with self.assertRaisesRegex(
            RuntimeError,
            "Invalid recovery backup"
        ):
            transaction.rollback()

        self.assertEqual(
            self.existing.read_bytes(),
            self.updated
        )

        self.assertEqual(
            self.new.read_bytes(),
            self.created
        )

    def test_12_external_modification_preserved(self):
        transaction = self.prepare()
        transaction.begin()

        self.publish_files()

        external = b"External modification"

        self.existing.write_bytes(external)

        with self.assertRaisesRegex(
            RuntimeError,
            "Unexpected external modification"
        ):
            transaction.rollback()

        self.assertEqual(
            self.existing.read_bytes(),
            external
        )

        self.assertEqual(
            self.new.read_bytes(),
            self.created
        )

    def test_13_duplicate_target_rejected(self):
        with self.assertRaisesRegex(
            RuntimeError,
            "Duplicate publication target"
        ):
            PublicationTransaction.prepare(
                self.live,
                self.recovery,
                [],
                [
                    (self.existing, self.updated),
                    (self.existing, self.updated)
                ]
            )

        self.assert_original_restored()

    def test_14_recovery_inside_live_rejected(self):
        with self.assertRaisesRegex(
            RuntimeError,
            "Recovery directory must be separate"
        ):
            PublicationTransaction.prepare(
                self.live,
                self.live / "recovery",
                [],
                [(self.existing, self.updated)]
            )

        self.assert_original_restored()

    def test_15_symbolic_link_target_rejected(self):
        self.new.symlink_to(self.unrelated)

        with self.assertRaisesRegex(
            RuntimeError,
            "Unsafe publication target"
        ):
            self.prepare()

        self.assertTrue(self.new.is_symlink())

        self.assertEqual(
            self.unrelated.read_bytes(),
            b"Unrelated website content"
        )

    def test_16_pending_transaction_blocks_new(self):
        self.prepare()

        with self.assertRaisesRegex(
            RuntimeError,
            "Incomplete publication requires recovery"
        ):
            self.prepare()

        self.assert_original_restored()

    def test_17_unrelated_files_preserved(self):
        transaction = self.prepare()
        transaction.begin()

        self.publish_files()
        transaction.rollback()

        self.assert_original_restored()

    def test_18_incomplete_commit_rejected(self):
        transaction = self.prepare()
        transaction.begin()

        atomic_write(
            self.new,
            self.created
        )

        with self.assertRaisesRegex(
            RuntimeError,
            "Published snapshot verification failed"
        ):
            transaction.commit()

        transaction.rollback()

        self.assert_original_restored()

    def test_19_missing_original_restored(self):
        transaction = self.prepare()
        transaction.begin()

        self.existing.unlink()

        transaction.rollback()

        self.assert_original_restored()

    def test_20_committed_transaction_not_recovered(self):
        transaction = self.prepare()
        transaction.begin()

        self.publish_files()
        transaction.commit()

        self.assertEqual(
            recover_pending(
                self.live, self.recovery
            ),
            0
        )

        self.assertEqual(
            self.existing.read_bytes(),
            self.updated
        )

        self.assertEqual(
            self.new.read_bytes(),
            self.created
        )

    def test_21_backup_failure_preserves_live(self):
        real_write = atomic_write

        def fail_backup(target, content, mode=0o644):
            if Path(target).parent.name == "backup":
                raise OSError("Simulated backup failure")

            return real_write(target, content, mode)

        with patch(
            "product_seo_recovery.atomic_write",
            side_effect=fail_backup
        ):
            with self.assertRaisesRegex(
                OSError,
                "Simulated backup failure"
            ):
                self.prepare()

        self.assert_original_restored()

        self.assertEqual(
            recover_pending(
                self.live, self.recovery
            ),
            1
        )

    def test_22_original_mtime_restored(self):
        original_mtime = 1700000000000000000

        os.utime(
            self.existing,
            ns=(original_mtime, original_mtime)
        )

        transaction = self.prepare()
        transaction.begin()

        self.publish_files()
        transaction.rollback()

        self.assertEqual(
            self.existing.stat().st_mtime_ns,
            original_mtime
        )

    def test_23_missing_manifest_blocks_recovery(self):
        self.recovery.mkdir(mode=0o700)

        incomplete = self.recovery / "incomplete"
        incomplete.mkdir(mode=0o700)

        with self.assertRaisesRegex(
            RuntimeError,
            "Recovery manifest missing"
        ):
            recover_pending(
                self.live, self.recovery
            )

        self.assert_original_restored()

    def test_24_interrupted_rollback_resumes(self):
        transaction = self.prepare()
        transaction.begin()

        self.publish_files()

        transaction.manifest["state"] = "rolling_back"
        transaction.save()

        atomic_write(
            self.existing,
            self.original,
            mode=0o640
        )

        self.assertEqual(
            recover_pending(
                self.live, self.recovery
            ),
            1
        )

        self.assert_original_restored()


    def test_25_interrupted_initialization_ignored(self):
        self.recovery.mkdir(mode=0o700)

        incomplete = (
            self.recovery / ".initializing-interrupted"
        )

        incomplete.mkdir(mode=0o700)

        self.assertEqual(
            pending_transactions(
                self.live, self.recovery
            ),
            []
        )

        self.assertEqual(
            recover_pending(
                self.live, self.recovery
            ),
            0
        )

        transaction = self.prepare()

        self.assertEqual(
            transaction.manifest["state"],
            "prepared"
        )

        self.assertTrue(incomplete.is_dir())

        self.assert_original_restored()

    def test_26_unsafe_initialization_permissions(self):
        self.recovery.mkdir(mode=0o700)

        incomplete = (
            self.recovery / ".initializing-unsafe"
        )

        incomplete.mkdir(mode=0o700)
        incomplete.chmod(0o755)

        with self.assertRaisesRegex(
            RuntimeError,
            "Unsafe initialization directory"
        ):
            pending_transactions(
                self.live, self.recovery
            )

        self.assert_original_restored()

    def test_27_initialization_symlink_rejected(self):
        self.recovery.mkdir(mode=0o700)

        incomplete = (
            self.recovery / ".initializing-symlink"
        )

        incomplete.symlink_to(
            self.destination,
            target_is_directory=True
        )

        with self.assertRaisesRegex(
            RuntimeError,
            "Unexpected recovery entry"
        ):
            pending_transactions(
                self.live, self.recovery
            )

        self.assert_original_restored()

    def test_28_modified_original_content_rejected(self):
        transaction = self.prepare()

        external = b"Modified after backup"

        self.existing.write_bytes(external)

        with self.assertRaisesRegex(
            RuntimeError,
            "Original snapshot changed"
        ):
            transaction.begin()

        self.assertEqual(
            self.existing.read_bytes(),
            external
        )

        self.assertEqual(
            transaction.reload(),
            "prepared"
        )

        self.assertFalse(self.new.exists())

    def test_29_modified_original_permissions_rejected(self):
        transaction = self.prepare()

        self.existing.chmod(0o600)

        with self.assertRaisesRegex(
            RuntimeError,
            "Original snapshot changed"
        ):
            transaction.begin()

        self.assertEqual(
            self.existing.read_bytes(),
            self.original
        )

        self.assertEqual(
            stat.S_IMODE(self.existing.stat().st_mode),
            0o600
        )

        self.assertEqual(
            transaction.reload(),
            "prepared"
        )

    def test_30_unexpected_new_target_rejected(self):
        transaction = self.prepare()

        external = b"Unexpected external file"

        self.new.write_bytes(external)

        with self.assertRaisesRegex(
            RuntimeError,
            "New target appeared during publication"
        ):
            transaction.begin()

        self.assertEqual(
            self.new.read_bytes(),
            external
        )

        self.assertEqual(
            transaction.reload(),
            "prepared"
        )

    def test_31_unrecorded_target_rejected(self):
        transaction = self.prepare()

        target = self.destination / (
            "unrecorded-product-"
            "123e4567-e89b-12d3-a456-426614174002.html"
        )

        with self.assertRaisesRegex(
            RuntimeError,
            "Publication target not recorded"
        ):
            transaction.verify_original(target)

        self.assert_original_restored()

    def test_32_outside_target_rejected(self):
        transaction = self.prepare()

        target = self.root / self.existing.name

        with self.assertRaisesRegex(
            RuntimeError,
            "Publication target outside product directory"
        ):
            transaction.verify_original(target)

        self.assert_original_restored()

    def test_33_failed_commit_manifest_write(self):
        transaction = self.prepare()
        transaction.begin()

        self.publish_files()

        with patch.object(
            transaction,
            "save",
            side_effect=OSError(
                "Simulated commit manifest failure"
            )
        ):
            with self.assertRaisesRegex(
                OSError,
                "Simulated commit manifest failure"
            ):
                transaction.commit()

        self.assertEqual(
            transaction.manifest["state"],
            "committed"
        )

        persisted = json.loads(
            transaction.manifest_path.read_text()
        )

        self.assertEqual(
            persisted["state"],
            "publishing"
        )

        transaction.rollback()

        self.assert_original_restored()

        self.assertEqual(
            transaction.reload(),
            "rolled_back"
        )

    def test_34_persisted_commit_prevents_rollback(self):
        transaction = self.prepare()
        transaction.begin()

        self.publish_files()
        transaction.commit()

        # Simulate stale in-memory state.
        transaction.manifest["state"] = "publishing"

        with self.assertRaisesRegex(
            RuntimeError,
            "Transaction cannot be rolled back: committed"
        ):
            transaction.rollback()

        self.assertEqual(
            self.existing.read_bytes(),
            self.updated
        )

        self.assertEqual(
            self.new.read_bytes(),
            self.created
        )

        self.assertEqual(
            transaction.reload(),
            "committed"
        )

    def test_35_invalid_persisted_manifest_rejected(self):
        transaction = self.prepare()
        transaction.begin()

        self.publish_files()

        manifest = json.loads(
            transaction.manifest_path.read_text()
        )

        manifest["live"] = str(
            self.root / "unexpected-live"
        )

        transaction.manifest_path.write_text(
            json.dumps(manifest)
        )

        with self.assertRaisesRegex(
            RuntimeError,
            "Invalid persisted recovery manifest"
        ):
            transaction.rollback()

        self.assertEqual(
            self.existing.read_bytes(),
            self.updated
        )

        self.assertEqual(
            self.new.read_bytes(),
            self.created
        )

    def test_36_failed_initial_manifest_creation(self):
        with patch(
            "product_seo_recovery.atomic_write",
            side_effect=OSError(
                "Simulated initial manifest failure"
            )
        ):
            with self.assertRaisesRegex(
                OSError,
                "Simulated initial manifest failure"
            ):
                self.prepare()

        directories = list(
            self.recovery.iterdir()
        )

        self.assertEqual(len(directories), 1)

        self.assertTrue(
            directories[0].name.startswith(
                ".initializing-"
            )
        )

        self.assertEqual(
            pending_transactions(
                self.live, self.recovery
            ),
            []
        )

        transaction = self.prepare()

        self.assertEqual(
            transaction.reload(),
            "prepared"
        )

        self.assert_original_restored()


if __name__ == "__main__":
    unittest.main(verbosity=2)
