"""Fixture-only variant inventory and exact offer validation tests."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

CUSTOMER = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(CUSTOMER / 'scripts'))
sys.path.insert(0, str(CUSTOMER / 'tools'))
from variant_inventory import scan_variants, validate_variant_inventory
from customer_release import inspect, build_inventory, PAGES, LANDINGS, CUSTOMER as RELEASE_CUSTOMER

PARENT = 'example-123e4567-e89b-12d3-a456-426614174000'
PATH = '/product/' + PARENT
URL = 'https://southwest.lk' + PATH
PRODUCT = 'product/' + PARENT + '.html'
BIG = '9007199254740993'


class VariantInventoryTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.product = dict(id=1, path=PATH, item_name='Example', image='https://southwest.lk/item.webp')
        self.variants = [dict(id=101, variant_sku='ONE', selling_price=100, available_quantity=1, is_default=True),
                         dict(id=BIG, variant_sku='TWO', selling_price=200, available_quantity=0),
                         dict(id=103, is_active=False)]
        self.payload = dict(product=self.product, variants=self.variants)
        self.write(PRODUCT, self.html())
        self.first = f'product-variants/{PARENT}/101.html'
        self.second = f'product-variants/{PARENT}/{BIG}.html'
        self.write(self.first, self.html('101'))
        self.write(self.second, self.html(BIG))

    def write(self, name, html):
        target = self.root / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(html)
        target.chmod(0o644)
        return target

    def html(self, key=None):
        schema = ''
        if key:
            js = '''import {productSchema} from './src/utils/structuredData.js';
const {product,variants,key}=JSON.parse(process.argv[1]);
console.log(JSON.stringify(productSchema(product,product.path,product.image,variants.find(v=>String(v.id)===key),variants)));'''
            result = subprocess.check_output(['node', '--input-type=module', '-e', js, json.dumps(dict(**self.payload, key=key))], cwd=CUSTOMER, text=True)
            schema = '<script id="southwest-jsonld-product" type="application/ld+json">'+result.strip()+'</script>'
        return f'<link rel="canonical" href="{URL}"><meta name="robots" content="noindex, nofollow">' + '<script id="southwest-product-data" type="application/json">'+json.dumps(self.payload)+'</script>'+schema

    def validate(self):
        return validate_variant_inventory(self.root, {PRODUCT})

    def offers(self, records):
        return subprocess.run(['node', str(CUSTOMER/'scripts/validate-product-offers.mjs')], input=json.dumps(records), text=True, capture_output=True)

    def test_exact_inventory_and_schema(self):
        names, records = self.validate()
        self.assertEqual(names, {self.first, self.second})
        self.assertEqual(self.offers(records).returncode, 0)
        self.assertEqual(records[-1]['schema']['offers']['availability'], 'https://schema.org/OutOfStock')

    def test_missing(self):
        (self.root/self.second).unlink()
        with self.assertRaises(ValueError): self.validate()

    def test_inactive_extra(self):
        self.write(f'product-variants/{PARENT}/103.html', self.html())
        with self.assertRaises(ValueError): self.validate()

    def test_wrong_catalog(self):
        (self.root/self.second).write_text(self.html(BIG).replace('"TWO"', '"OTHER"'))
        with self.assertRaises(ValueError): self.validate()

    def test_wrong_schema(self):
        self.write(self.second, self.html('101'))
        _, records = self.validate()
        self.assertNotEqual(self.offers(records).returncode, 0)

    def test_wrong_robots(self):
        self.write(self.second, self.html(BIG).replace('noindex, nofollow', 'index, follow'))
        with self.assertRaises(ValueError): self.validate()

    def test_wrong_canonical(self):
        self.write(self.second, self.html(BIG).replace(f'href="{URL}"', 'href="https://southwest.lk/shop"'))
        with self.assertRaises(ValueError): self.validate()

    def test_symlink(self):
        (self.root/self.second).unlink()
        (self.root/self.second).symlink_to(self.root/self.first)
        with self.assertRaises(ValueError): self.validate()

    def test_public_permissions(self):
        (self.root/'product-variants').chmod(0o755)
        (self.root/self.first).parent.chmod(0o755)
        self.assertEqual(scan_variants(self.root, public=True), {self.first,self.second})
        (self.root/self.second).chmod(0o600)
        with self.assertRaises(ValueError): scan_variants(self.root, public=True)

    def test_disabled(self):
        (self.root/self.first).unlink()
        (self.root/self.second).unlink()
        (self.root/self.first).parent.rmdir()
        (self.root/'product-variants').rmdir()
        self.assertEqual(self.validate(), (set(), []))

    def test_parent_offer(self):
        _, records = self.validate()
        record = records[0]
        record.pop('explicitVariantId')
        self.assertEqual(self.offers([record]).returncode, 0)

    def test_duplicate_active(self):
        self.payload['variants'].append(self.variants[0])
        self.write(PRODUCT,self.html())
        with self.assertRaises(ValueError): self.validate()

    def test_unsafe_numeric_id(self):
        self.variants[1]['id'] = int(BIG)
        self.write(PRODUCT,self.html())
        with self.assertRaises(ValueError): self.validate()

    def test_duplicate_embedded_data(self):
        self.write(self.second, self.html(BIG) + self.html(BIG))
        with self.assertRaises(ValueError): self.validate()

    def test_missing_schema(self):
        self.write(self.second, self.html())
        _, records = self.validate()
        self.assertNotEqual(self.offers(records).returncode, 0)

    def test_full_build_inventory(self):
        # Actual inventory against a minimal synthetic Vite build. Only Git's
        # public file listing is mocked; the Node schema validator runs normally.
        bundle = 'assets/index-Abcdef12.js'
        module = f'<script type="module" src="/{bundle}"></script>'
        marker = '<meta name="southwest-product-lifecycle" content="1">'
        for name in PAGES:
            url = 'https://southwest.lk/' + ('' if name == 'index.html' else name[:-5])
            head = '' if name in ('404.html','app-shell.html') else f'<link rel="canonical" href="{url}"><meta property="og:url" content="{url}">'
            self.write(name, head + marker + module)
        self.product.update(slug='example', public_id=PARENT[-36:])
        self.write(PRODUCT, self.html() + f'<meta property="og:url" content="{URL}">' + module)
        for name,key in ((self.first,'101'),(self.second,BIG)):
            self.write(name,self.html(key)+f'<meta property="og:url" content="{URL}">'+module)
        self.write(bundle,'fixture')
        self.write('.vite/manifest.json',json.dumps({'index.html':{'file':bundle}}))
        self.write('.vite/ssr-manifest.json','{}')
        config = (RELEASE_CUSTOMER/'public/.htaccess').read_text()
        self.write('.htaccess', config)
        if 'utility-shell.html [END]' in config:
            self.write('utility-shell.html', '<meta name="robots" content="noindex, nofollow">' + module)
            self.write('storefront-seo-route.php', (RELEASE_CUSTOMER/'public/storefront-seo-route.php').read_text())
        self.write('product-route.php',(RELEASE_CUSTOMER/'public/product-route.php').read_text())
        urls = ['https://southwest.lk/'] + ['https://southwest.lk/'+name for name in LANDINGS] + [URL]
        self.write('sitemap.xml','<urlset>'+''.join(f'<url><loc>{url}</loc></url>' for url in urls)+'</urlset>')
        bad_variant = self.html(BIG)+module
        with patch('customer_release.subprocess.check_output',return_value=b'public/.htaccess\0public/sitemap.xml\0'):
            bundles, products, public = build_inventory(self.root)
            self.assertEqual(bundles,{bundle})
            self.assertEqual(products,{PRODUCT})
            self.assertIn('product-route.php',public)
            if 'utility-shell.html [END]' in config:
                utility = self.root / 'utility-shell.html'
                approved = utility.read_text()
                utility.unlink()
                with self.assertRaisesRegex(ValueError, 'utility-shell'):
                    build_inventory(self.root)
                self.write('utility-shell.html', approved.replace('noindex, nofollow', 'index, follow'))
                with self.assertRaisesRegex(ValueError, 'Unsafe utility shell metadata'):
                    build_inventory(self.root)
                self.write('utility-shell.html', approved)
            self.write(self.second,bad_variant)
            with self.assertRaises(ValueError): build_inventory(self.root)

    def test_release_payload_and_backup(self):
        # Isolate release reconciliation from unrelated full Vite build inputs.
        live = self.root/'live'
        live.mkdir()
        (live/'assets').mkdir()
        (live/'.htaccess').write_text('fixture')
        (self.root/'.htaccess').write_text('fixture')
        (self.root/'app-shell.html').write_text('fixture')
        previous = live/self.first
        previous.parent.mkdir(parents=True)
        previous.parent.chmod(0o755)
        previous.parent.parent.chmod(0o755)
        previous.write_text('old fixture')
        previous.chmod(0o644)
        with patch('customer_release.build_inventory', return_value=(set(), {PRODUCT}, set())):
            inventory, payload, backup = inspect(self.root,live)
        self.assertEqual(inventory['new_variant_snapshots'], sorted([self.first,self.second]))
        self.assertTrue({self.first,self.second} <= payload)
        self.assertIn(self.first, backup)
        self.assertNotIn(self.second, backup)
        (self.root/self.first).unlink()
        with patch('customer_release.build_inventory', return_value=(set(), {PRODUCT}, set())):
            with self.assertRaisesRegex(ValueError, 'Variant removal'):
                inspect(self.root,live)


if __name__ == '__main__':
    unittest.main()
