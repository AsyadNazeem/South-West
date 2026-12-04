import json
import sys
import tempfile
import unittest
from pathlib import Path
from shutil import copytree

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
from landing_inventory import MARKER, INVENTORY, check_replacement, validate_landings
from product_seo_recovery import PublicationTransaction, atomic_write, recover_pending


class LandingPublicationTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.stage = self.root/'stage'
        (self.stage/'product').mkdir(parents=True)
        self.entity = {'kind':'brand','id':'1','slug':'demo','name':'Demo','ancestors':[]}
        self.path = '/brand/demo'
        self.file = 'landing-brand-demo--1.html'
        self.product = '/product/lamp-00000000-0000-0000-0000-000000000001'
        self.origin = 'https://southwest.lk'
        self.write(self.stage, True)
        self.live = self.root/'live'
        copytree(self.stage,self.live)
        (self.live/'app-shell.html').write_bytes(MARKER)

    def write(self, root, eligible):
        products = [self.product] if eligible else []
        html = MARKER.decode()+'<h1>Demo</h1><link rel="canonical" href="'+self.origin+self.path+'">'
        html += '<meta name="robots" content="'+('index, follow' if eligible else 'noindex, nofollow')+'">'
        html += '<script id="southwest-landing-state" type="application/json">'+json.dumps([self.entity,len(products),products])+'</script>'
        schema = {'url':self.origin+self.path,'mainEntity':{'itemListElement':[{'url':self.origin+p} for p in products]}}
        html += '<script id="southwest-jsonld-landing" type="application/ld+json">'+json.dumps(schema)+'</script>'
        html += ''.join('<a href="'+p+'">Lamp</a>' for p in products)
        (root/self.file).write_text(html)
        (root/'brands.html').write_text('<a href="/brand/demo">Demo</a>')
        (root/'categories.html').write_text('<h1>Categories</h1>')
        (root/INVENTORY).write_text(json.dumps({'success':True,'data':[self.entity],'count':1}))
        if eligible:
            (root/(self.product[1:]+'.html')).write_text('<script id="southwest-product-data" type="application/json">{"product":{"brand_id":1}}</script>')

    def test_check_membership_and_review_before_retirement(self):
        names, urls = validate_landings(self.stage)
        self.assertEqual(urls,{self.origin+self.path})
        self.assertEqual(check_replacement(self.live,self.stage,names),set())
        (self.stage/(self.product[1:]+'.html')).unlink()
        with self.assertRaisesRegex(ValueError,'metadata|membership'):
            validate_landings(self.stage)
        self.write(self.stage,False)
        names,urls = validate_landings(self.stage)
        self.assertEqual(urls,set())
        with self.assertRaisesRegex(ValueError,'reviewed'):
            check_replacement(self.live,self.stage,names)
        approved = self.root/'reviewed.json'
        approved.write_text(json.dumps({'entities':[['brand','1','demo']],'members':{}}))
        self.assertEqual(check_replacement(self.live,self.stage,names,approved),set())
        (self.stage/self.file).unlink()
        (self.stage/'brands.html').write_text('<h1>Brands</h1>')
        (self.stage/INVENTORY).write_text('{"success":true,"data":[],"count":0}')
        names,_ = validate_landings(self.stage)
        with self.assertRaisesRegex(ValueError,'reviewed'):
            check_replacement(self.live,self.stage,names,approved)
        approved.write_text('{"entities":[],"members":{}}')
        self.assertEqual(check_replacement(self.live,self.stage,names,approved),{self.file})

    def test_mixed_interrupted_publication_restores_original_bytes(self):
        recovery = self.root/'recovery'
        target = self.live/self.file
        original = target.read_bytes()
        new = self.live/'landing-category-added--1.html'
        tx = PublicationTransaction.prepare(self.live,recovery,[(new,b'new')],[(self.live/'brands.html',b'updated')],[(target,b'')])
        tx.bind_frontend_identity()
        tx.begin()
        atomic_write(new,b'new')
        target.unlink()
        recover_pending(self.live,recovery)
        self.assertEqual(target.read_bytes(),original)
        self.assertFalse(new.exists())
