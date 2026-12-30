"""Exercise the actual PHP gateway against a loopback-only mock resolver."""
import http.client
import http.server
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
import threading
import time
import unittest

CUSTOMER = Path(__file__).resolve().parents[1]
UUID = '123e4567-e89b-12d3-a456-426614174000'
OTHER_UUID = '123e4567-e89b-12d3-a456-426614174001'
TOKEN = 'fixture-' + UUID
PATH = '/product/' + TOKEN
VARIANT = '9007199254740993'


class Resolver(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        token = self.path.rsplit('/', 1)[-1]
        result = {'status': 200, 'path': PATH, 'name': 'Fixture', 'price': 100}
        if token == 'old-' + UUID:
            result['status'] = 301
        elif token == 'retired-' + OTHER_UUID:
            result['status'] = 301
        elif token == 'missing-' + UUID:
            result = {'status': 404}
        elif token == 'gone-' + UUID:
            result = {'status': 410}
        elif token == 'offline-' + UUID:
            self.send_error(503)
            return
        data = json.dumps(result).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *args):
        pass


class VariantRoutingTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.temp.cleanup)
        cls.root = Path(cls.temp.name)
        shutil.copyfile(CUSTOMER / 'public/product-route.php', cls.root / 'product-route.php')
        (cls.root / 'product').mkdir()
        (cls.root / 'product' / (TOKEN + '.html')).write_text('PARENT OFFER')
        cls.snapshots = cls.root / 'product-variants' / TOKEN
        cls.snapshots.mkdir(parents=True)
        (cls.snapshots / (VARIANT + '.html')).write_text('EXACT VARIANT OFFER')
        (cls.snapshots / '8.html').write_text('OUT OF STOCK VARIANT')
        (cls.root / 'app-shell.html').write_text('<html><head></head><body><div id="app"></div></body></html>')
        cls.resolver = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Resolver)
        cls.addClassCleanup(cls.resolver.server_close)
        threading.Thread(target=cls.resolver.serve_forever, daemon=True).start()
        cls.addClassCleanup(cls.resolver.shutdown)
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            cls.port = sock.getsockname()[1]
        env = dict(os.environ, SW_PRODUCT_RESOLVER_LOOPBACK_PORT=str(cls.resolver.server_port))
        cls.php = subprocess.Popen(['php', '-S', f'127.0.0.1:{cls.port}', 'product-route.php'], cwd=cls.root, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        cls.addClassCleanup(cls.stop_php)
        for _ in range(100):
            try:
                with socket.create_connection(('127.0.0.1', cls.port), timeout=.1):
                    break
            except OSError:
                if cls.php.poll() is not None:
                    raise RuntimeError('PHP server exited')
                time.sleep(.05)
        else:
            raise RuntimeError('PHP server did not start')

    @classmethod
    def stop_php(cls):
        cls.php.terminate()
        try:
            cls.php.wait(timeout=5)
        except subprocess.TimeoutExpired:
            cls.php.kill()
            cls.php.wait()

    def request(self, path):
        conn = http.client.HTTPConnection('127.0.0.1', self.port, timeout=10)
        try:
            conn.request('GET', path)
            response = conn.getresponse()
            return response.status, dict(response.getheaders()), response.read().decode()
        finally:
            conn.close()

    def test_parent(self):
        status, headers, body = self.request(PATH + '?utm_source=test')
        self.assertEqual((status, body), (200, 'PARENT OFFER'))
        self.assertEqual(headers['Cache-Control'], 'private, no-store')

    def test_exact_variant(self):
        for query in ('variant=' + VARIANT, 'utm_source=test&%76ariant=' + VARIANT):
            status, headers, body = self.request(PATH + '?' + query)
            self.assertEqual((status, body), (200, 'EXACT VARIANT OFFER'))
            self.assertEqual(headers['X-Robots-Tag'], 'noindex, nofollow')

    def test_out_of_stock(self):
        self.assertEqual(self.request(PATH + '?variant=8')[2], 'OUT OF STOCK VARIANT')

    def test_invalid_queries(self):
        for query in ('variant', 'variant=', 'variant=0', 'variant=01', 'variant=-1', 'variant=1e2', 'variant=1&variant=8', 'variant=8&%76ariant=8', 'variant%5B%5D=8', 'variant=8%2F..', 'variant=123456789012345678901'):
            with self.subTest(query=query):
                status, _, body = self.request(PATH + '?' + query)
                self.assertEqual(status, 404)
                self.assertNotIn('OFFER', body)

    def test_missing_snapshot(self):
        status, headers, body = self.request(PATH + '?variant=999')
        self.assertEqual(status, 200)
        self.assertIn('id="app"', body)
        self.assertNotIn('OFFER', body)
        self.assertEqual(headers['X-Robots-Tag'], 'noindex, nofollow')

    def test_rename(self):
        query = 'variant=8&utm_source=test%20campaign'
        status, headers, _ = self.request('/product/old-' + UUID + '?' + query)
        self.assertEqual(status, 301)
        self.assertEqual(headers['Location'], 'https://southwest.lk' + PATH + '?' + query)

    def test_replacement(self):
        status, headers, _ = self.request('/product/retired-' + OTHER_UUID + '?variant=8&utm_source=test%20campaign')
        self.assertEqual(status, 301)
        self.assertEqual(headers['Location'], 'https://southwest.lk' + PATH + '?utm_source=test%20campaign')

    def test_resolver_status(self):
        for prefix, expected in [('missing', 404), ('gone', 410), ('offline', 503)]:
            self.assertEqual(self.request('/product/' + prefix + '-' + UUID + '?variant=8')[0], expected)

    def test_symlink(self):
        link = self.snapshots / '7.html'
        link.symlink_to(self.root / 'product' / (TOKEN + '.html'))
        try:
            self.assertEqual(self.request(PATH + '?variant=7')[0], 503)
        finally:
            link.unlink()

    def test_internal_gateway_path(self):
        self.assertEqual(self.request('/product-variants/' + TOKEN + '/8.html')[0], 404)


if __name__ == '__main__':
    unittest.main(verbosity=2)
