"""Nested variant paths use the same durable transaction as parent snapshots."""
import os
from pathlib import Path
import stat
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from product_seo_recovery import (
    PublicationTransaction, atomic_write, ensure_variant_parent,
    publication_target, recover_pending, variant_filename,
)


class VariantPublicationRecoveryTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.live = self.root / 'live'
        (self.live / 'product').mkdir(parents=True)
        self.recovery = self.root / 'recovery'
        (self.live / 'app-shell.html').write_bytes(b'shell')
        self.a = self.live / 'product-variants/a-123e4567-e89b-12d3-a456-426614174000/101.html'
        self.b = self.live / 'product-variants/b-123e4567-e89b-12d3-a456-426614174001/101.html'
        self.c = self.a.with_name('9007199254740993.html')

    def write(self, target, content):
        ensure_variant_parent(self.live, target)
        atomic_write(target, content)

    def prepare(self, new=(), changed=(), retired=()):
        tx = PublicationTransaction.prepare(self.live, self.recovery, new, changed, retired)
        tx.bind_frontend_identity()
        return tx

    def test_nested_commit(self):
        self.write(self.a, b'old')
        self.write(self.b, b'retire')
        tx = self.prepare([(self.c, b'new')], [(self.a, b'updated')], [(self.b, b'')])
        tx.begin()
        for path, content in [(self.a, b'updated'), (self.c, b'new')]:
            tx.verify_original(path)
            self.write(path, content)
        tx.verify_original(self.b)
        self.b.unlink()
        tx.commit()
        self.assertEqual(self.a.read_bytes(), b'updated')
        self.assertEqual(self.c.read_bytes(), b'new')
        self.assertFalse(self.b.exists())
        self.assertEqual(tx.manifest['state'], 'committed')

    def test_nested_interrupted_recovery_and_distinct_backups(self):
        self.write(self.a, b'first')
        self.write(self.b, b'second')
        tx = self.prepare([(self.c, b'new')], [(self.a, b'updated')], [(self.b, b'')])
        for path, content in [(self.a, b'first'), (self.b, b'second')]:
            backup = tx.directory / 'backup' / path.relative_to(self.live)
            self.assertEqual(backup.read_bytes(), content)
            self.assertEqual(stat.S_IMODE(backup.stat().st_mode), 0o600)
            self.assertEqual(stat.S_IMODE(backup.parent.stat().st_mode), 0o700)
        tx.begin()
        self.write(self.a, b'updated')
        self.write(self.c, b'new')
        self.b.unlink()
        self.assertEqual(recover_pending(self.live, self.recovery), 1)
        self.assertEqual(self.a.read_bytes(), b'first')
        self.assertEqual(self.b.read_bytes(), b'second')
        self.assertFalse(self.c.exists())
        self.assertEqual(recover_pending(self.live, self.recovery), 0)

    def test_prepare_does_not_create_live_directories(self):
        tx = self.prepare([(self.a, b'new')])
        self.assertFalse(self.a.parent.exists())
        tx.begin()
        previous = os.umask(0o077)
        try:
            self.write(self.a, b'new')
        finally:
            os.umask(previous)
        self.assertEqual(stat.S_IMODE(self.a.parent.stat().st_mode), 0o755)
        tx.rollback()
        self.assertFalse(self.a.exists())

    def test_unsafe_names_rejected(self):
        for name in ['product-variants/../101.html', str(self.a),
                     self.a.relative_to(self.live).as_posix().replace('101.html', '01.html'),
                     self.a.relative_to(self.live).as_posix() + '/extra']:
            with self.subTest(name=name):
                self.assertFalse(variant_filename(name))
                with self.assertRaises(RuntimeError):
                    publication_target(self.live, name)

    def test_symlink_parent_rejected(self):
        outside = self.root / 'outside'
        outside.mkdir()
        (self.live / 'product-variants').symlink_to(outside, target_is_directory=True)
        with self.assertRaisesRegex(RuntimeError, 'Unsafe nested directory'):
            self.prepare([(self.a, b'new')])
        self.assertEqual(list(outside.iterdir()), [])

    def test_external_change_blocks_recovery(self):
        self.write(self.a, b'old')
        tx = self.prepare(changed=[(self.a, b'new')])
        tx.begin()
        self.write(self.a, b'external')
        with self.assertRaisesRegex(RuntimeError, 'Unexpected external modification'):
            tx.rollback()
        self.assertEqual(self.a.read_bytes(), b'external')

    def test_private_live_directory_rejected(self):
        self.write(self.a, b'old')
        self.a.parent.chmod(0o700)
        with self.assertRaisesRegex(RuntimeError, 'Unsafe variant directory permissions'):
            self.prepare(changed=[(self.a, b'new')])

    def test_backup_parent_symlink_blocks_recovery(self):
        self.write(self.a, b'old')
        tx = self.prepare(changed=[(self.a, b'new')])
        tx.begin()
        self.write(self.a, b'new')
        parent = tx.directory / 'backup' / self.a.parent.relative_to(self.live)
        moved = parent.with_name('moved')
        parent.rename(moved)
        parent.symlink_to(moved, target_is_directory=True)
        with self.assertRaisesRegex(RuntimeError, 'Unsafe nested directory'):
            tx.rollback()
        self.assertEqual(self.a.read_bytes(), b'new')


if __name__ == '__main__':
    unittest.main()
