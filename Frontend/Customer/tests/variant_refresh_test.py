"""Exercise the real refresh CLI against private fixture roots only."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

CUSTOMER = Path(__file__).resolve().parents[1]
SCRIPTS = CUSTOMER / 'scripts'
sys.path.insert(0, str(CUSTOMER / 'tools'))
from hosting_config import PHP_BEGIN, PHP_END

PARENT = 'example-123e4567-e89b-12d3-a456-426614174000'
UUID = '123e4567-e89b-12d3-a456-426614174000'
BIG = '9007199254740993'


class VariantRefreshTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.live = self.root / 'live'
        self.stage = self.root / 'stage'
        self.parent = PARENT
        self.product = dict(id=1, public_id=UUID, slug='example',
                            path='/product/' + self.parent, item_name='Example', image='https://southwest.lk/item.webp')
        self.variants = [dict(id=101, variant_sku='ONE', selling_price=100, available_quantity=1, is_default=True),
                         dict(id=BIG, variant_sku='TWO', selling_price=200, available_quantity=0)]
        self.shell = '<html><script type="module" src="/assets/example.js"></script></html>'
        self.write(self.live, 'app-shell.html', self.shell)
        self.write(self.live, 'index.html', self.shell)
        self.write(self.live, 'assets/example.js', 'fixture')
        self.write(self.live, 'product-route.php', (CUSTOMER/'public/product-route.php').read_text())
        self.write(self.live, '.htaccess', (CUSTOMER/'public/.htaccess').read_text()+'\n'+ '\n'.join([PHP_BEGIN.decode(), '# Set the "ea-php84" package as the default PHP language.', '<IfModule mime_module>', '  AddHandler application/x-httpd-ea-php84___lsphp .php .php8 .phtml', '</IfModule>', PHP_END.decode(), '']))
        (self.live/'product').mkdir()
        self.build()

    def write(self, root, name, data):
        p = root/name
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(data)
        p.chmod(0o644)
        return p

    def snapshot(self, variant, explicit=False):
        URL = 'https://southwest.lk' + self.product['path']
        payload = dict(product=self.product, variants=self.variants)
        js = """import {productSchema} from './src/utils/structuredData.js';
const {product,variants,key}=JSON.parse(process.argv[1]);
console.log(JSON.stringify(productSchema(product,product.path,product.image,variants.find(v=>String(v.id)===key),variants)));"""
        schema = subprocess.check_output(['node','--input-type=module','-e',js,json.dumps(dict(**payload,key=str(variant['id'])))],cwd=CUSTOMER,text=True).strip()
        robots = 'noindex, nofollow' if explicit else 'index, follow'
        price = f"{variant['selling_price']:,.2f}"
        stock = 'In stock' if variant['available_quantity'] else 'Out of stock'
        sku = variant['variant_sku']
        head = f'<link rel="canonical" href="{URL}"><meta property="og:url" content="{URL}"><meta property="og:type" content="product"><meta name="robots" content="{robots}">'
        for key in ('og:title','og:description','og:image','twitter:title','twitter:description','twitter:image'):
            head += f'<meta name="{key}" content="fixture">'
        return self.shell + head + f'<script id="southwest-product-data" type="application/json">{json.dumps(payload)}</script><script id="southwest-jsonld-product" type="application/ld+json">{schema}</script>' + f'<main data-static-product-preview><section class="static-product-details"><h1>Example</h1><img src="{self.product["image"]}" alt="Example"><p class="static-product-price">LKR {price}</p><p class="static-product-availability">{stock}</p><p>Product SKU: {sku}</p></section><section class="static-product-specifications"><h2>Selected variant specifications</h2><dl><dt>Variant SKU</dt><dd>{sku}</dd></dl></section></main>'

    def name(self, key, parent=None):
        return f'product-variants/{parent or self.parent}/{key}.html'

    def rename_product(self):
        self.parent = 'example-renamed-' + UUID
        self.product['slug'] = 'example-renamed'
        self.product['path'] = '/product/' + self.parent

    def migration_review(self, keys):
        moves = [
            {
                'from': self.name(key, PARENT),
                'to': self.name(key),
                'product_uuid': UUID,
                'variant_id': str(key),
            }
            for key in keys
        ]

        migration = self.write(
            self.root, 'migrations.json',
            json.dumps({'version': 1, 'migrations': moves})
        )

        catalog = self.write(
            self.root, 'catalog.json',
            json.dumps([self.product['path']])
        )

        variants = self.write(
            self.root, 'approved.json',
            json.dumps([self.name(v['id']) for v in self.variants])
        )

        return (
            '--reviewed-variants', str(variants),
            '--reviewed-catalog', str(catalog),
            '--reviewed-variant-migrations', str(migration)
        )

    def build(self):
        import shutil
        if self.stage.exists(): shutil.rmtree(self.stage)
        self.write(self.stage,'index.html',self.shell)
        URL = 'https://southwest.lk' + self.product['path']
        self.write(self.stage,'product/'+self.parent+'.html',self.snapshot(self.variants[0]))
        self.write(self.stage,'sitemap.xml',f'<urlset><url><loc>{URL}</loc></url></urlset>')
        for variant in self.variants:
            self.write(self.stage,self.name(variant['id']),self.snapshot(variant, True))

    def run_cli(self, *args, okay=True, enabled=True, inject_failure=False):
        command = [sys.executable,'-B',str(SCRIPTS/'refresh-product-seo.py'),'--stage',str(self.stage),'--live',str(self.live),'--recovery-root',str(self.root/'recovery'),'--lock',str(self.root/'publisher.lock')]
        if inject_failure:
            # Deliberately fail immediately before commit, after writes and
            # retirements. All targets are private fixtures.
            script = """import runpy, sys
from pathlib import Path
sys.path.insert(0, str(Path(sys.argv[1]).parent))
import product_seo_recovery as recovery
def fail_commit(self):
    raise RuntimeError('Injected pre-commit failure')
recovery.PublicationTransaction.commit = fail_commit
sys.argv = sys.argv[1:]
runpy.run_path(sys.argv[0], run_name='__main__')"""
            command = command[:2] + ['-c', script] + command[2:]
        if enabled: command.append('--variant-snapshots')
        result = subprocess.run(command+list(args), capture_output=True,text=True,timeout=30)
        if okay: self.assertEqual(result.returncode,0,result.stdout+result.stderr)
        else: self.assertNotEqual(result.returncode,0,result.stdout+result.stderr)
        return result

    def test_dry_run(self):
        self.run_cli()
        self.assertFalse((self.live/'product-variants').exists())
        self.assertFalse((self.root/'recovery').exists())

    def test_create_update_retire(self):
        self.run_cli('--publish')
        self.assertTrue((self.live/self.name(BIG)).is_file())

        self.variants[0]['selling_price'] = 300
        self.variants[0]['available_quantity'] = 0
        self.build()
        self.run_cli('--publish')

        self.assertIn(
            'LKR 300.00',
            (self.live/self.name(101)).read_text()
        )
        self.assertIn(
            'Out of stock',
            (self.live/self.name(101)).read_text()
        )

        old_parent = self.live/'product'/f'{PARENT}.html'
        old_parent_bytes = old_parent.read_bytes()

        self.rename_product()
        self.build()

        result = self.run_cli('--publish', okay=False)
        self.assertIn(
            'requires a current --reviewed-variant-migrations',
            result.stdout + result.stderr
        )
        self.assertTrue((self.live/self.name(BIG, PARENT)).is_file())

        review = self.migration_review([101, BIG])
        self.run_cli('--publish', *review)

        for key in (101, BIG):
            self.assertFalse((self.live/self.name(key, PARENT)).exists())
            self.assertEqual(
                (self.live/self.name(key)).read_bytes(),
                (self.stage/self.name(key)).read_bytes()
            )

        # This minimal shell does not enable product lifecycle retirement.
        self.assertEqual(old_parent.read_bytes(), old_parent_bytes)

        new_parent = f'product/{self.parent}.html'
        self.assertEqual(
            (self.live/new_parent).read_bytes(),
            (self.stage/new_parent).read_bytes()
        )

        self.run_cli('--publish')

    def test_failed_commit_restores_replaced_retired_and_new(self):
        self.run_cli('--publish')

        before = {
            str(p.relative_to(self.live)):
            (p.read_bytes(), p.stat().st_mode, p.stat().st_mtime_ns)
            for p in self.live.rglob('*') if p.is_file()
        }

        self.variants[0]['selling_price'] = 350
        self.variants.append(dict(
            id=303, variant_sku='THREE',
            selling_price=400, available_quantity=1
        ))

        self.rename_product()
        self.build()

        review = self.migration_review([101, BIG])

        result = self.run_cli(
            '--publish', *review,
            okay=False, inject_failure=True
        )

        self.assertIn(
            'Injected pre-commit failure',
            result.stdout + result.stderr
        )
        self.assertIn('rolled back', result.stdout)

        after = {
            str(p.relative_to(self.live)):
            (p.read_bytes(), p.stat().st_mode, p.stat().st_mtime_ns)
            for p in self.live.rglob('*') if p.is_file()
        }

        self.assertEqual(before, after)

        self.run_cli('--publish', *review)

        for key in (101, BIG):
            self.assertFalse((self.live/self.name(key, PARENT)).exists())

        for key in (101, BIG, 303):
            self.assertEqual(
                (self.live/self.name(key)).read_bytes(),
                (self.stage/self.name(key)).read_bytes()
            )

    def test_permanent_variant_removal_rejected(self):
        self.run_cli('--publish')

        before = (self.live/self.name(BIG)).read_bytes()

        self.variants.pop()
        self.build()

        review = self.migration_review([BIG])
        result = self.run_cli('--publish', *review, okay=False)

        self.assertIn(
            'Stable variant removed or replacement missing',
            result.stdout + result.stderr
        )

        self.assertEqual(
            before, (self.live/self.name(BIG)).read_bytes()
        )

    def test_disabled_rejects_existing_variant_inventory(self):
        self.run_cli('--publish')
        import shutil
        shutil.rmtree(self.stage/'product-variants')
        self.run_cli('--publish',okay=False,enabled=False)
        self.assertTrue((self.live/self.name(BIG)).is_file())

    def test_unreviewed_config_rejected(self):
        (self.live/'.htaccess').write_text('unreviewed')
        self.run_cli('--publish',okay=False)
        self.assertFalse((self.live/'product-variants').exists())

    def test_visible_stock_rejected(self):
        file = self.stage/self.name(BIG)
        file.write_text(file.read_text().replace('>Out of stock<','>In stock<'))
        self.run_cli('--publish',okay=False)
        self.assertFalse((self.live/'product-variants').exists())

    def test_visible_price_rejected(self):
        file = self.stage/self.name(BIG)
        file.write_text(file.read_text().replace('LKR 200.00','LKR 100.00'))
        self.run_cli('--publish',okay=False)
        self.assertFalse((self.live/'product-variants').exists())

    def test_visible_sku_rejected(self):
        file = self.stage/self.name(BIG)
        file.write_text(file.read_text().replace('Product SKU: TWO','Product SKU: ONE'))
        self.run_cli('--publish',okay=False)
        self.assertFalse((self.live/'product-variants').exists())

    def test_disabled_rejects_variant_stage(self):
        self.run_cli('--publish',okay=False,enabled=False)
        self.assertFalse((self.live/'product-variants').exists())

    def test_unreviewed_gateway_rejected(self):
        (self.live/'product-route.php').write_text('unreviewed')
        self.run_cli('--publish',okay=False)
        self.assertFalse((self.live/'product-variants').exists())

    def test_wrong_review_rejected(self):
        self.run_cli('--publish')
        review = self.write(self.root,'approved.json','[]')

        result = self.run_cli(
            '--publish', '--reviewed-variants',
            str(review), okay=False
        )

        self.assertIn(
            'Reviewed variant inventory differs from candidate',
            result.stdout + result.stderr
        )
        self.assertTrue((self.live/self.name(BIG)).exists())


if __name__ == '__main__': unittest.main()
