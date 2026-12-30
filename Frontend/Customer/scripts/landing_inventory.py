"""Independently reconcile taxonomy snapshots and product links before publication."""
import json
import re
from collections import defaultdict
from pathlib import Path
from shop_crawl import Links, ORIGIN

MARKER = b'<meta name="southwest-landings" content="1">'
SLUG = r'[a-z0-9]+(?:-[a-z0-9]+)*'
FILE = re.compile(r'landing-(category|brand)-(' + SLUG + r')--([1-9][0-9]{0,3})\.html')
DIRECTORIES = {'categories.html', 'brands.html'}
INVENTORY = 'landing-inventory.json'


def check(condition, message):
    if not condition:
        raise ValueError(message)


def filename(path, page):
    kind, slug = path.strip('/').split('/')
    return f'landing-{kind}-{slug}--{page}.html'


def script(html, key):
    matches = re.findall(r'<script id="' + key + r'" type="application/(?:ld\+)?json">(.*?)</script>', html, re.S)
    check(len(matches) == 1, 'Missing or duplicate embedded data: ' + key)
    return json.loads(matches[0])


def validate_landings(root):
    inventory = json.loads((root / INVENTORY).read_bytes())
    entities = inventory['data']
    check(inventory['success'] is True and inventory['count'] == len(entities), 'Incomplete entity inventory')
    by_id, paths = {}, {}
    for row in entities:
        key = (row['kind'], str(row['id']))
        path = '/' + row['kind'] + '/' + row['slug']
        check(key[0] in ('category','brand') and re.fullmatch(SLUG,row['slug']) and len(row['slug']) <= 120
              and key not in by_id and path not in paths, 'Invalid landing identity')
        by_id[key] = path
        paths[path] = row
    for row in entities:
        for i, parent in enumerate(row['ancestors']):
            parent_row = paths[by_id['category', str(parent)]]
            check(row['kind'] == 'category' and parent_row['ancestors'] == row['ancestors'][:i],
                  'Invalid landing hierarchy')
    members = defaultdict(list)
    for file in (root/'product').glob('*.html'):
        p = script(file.read_text(),'southwest-product-data')['product']
        for kind in ('brand','category'):
            path = by_id.get((kind, str(p.get(kind+'_id'))))
            if path:
                for target in [path, *(by_id['category', str(i)] for i in paths[path]['ancestors'])]:
                    members[target].append('/product/'+file.stem)
    names = {INVENTORY, *DIRECTORIES}
    sitemap = set()
    for kind, directory in [('brand','brands'),('category','categories')]:
        hub = Links((root/(directory+'.html')).read_text())
        wanted = {p for p in paths if p.startswith('/'+kind+'/')}
        check(wanted == {h for h in hub.hrefs if h.startswith('/'+kind+'/')}, 'Incomplete directory '+directory)
    for path, row in paths.items():
        listed = sorted(members[path],key=lambda p:p[-36:].lower())
        if listed:
            sitemap.add(ORIGIN+path)
        count = max(1,(len(listed)+19)//20)
        graph = {}
        for page in range(1,count+1):
            name = filename(path,page)
            names.add(name)
            html = (root/name).read_text()
            links = Links(html)
            url = path if page == 1 else f'{path}/page/{page}'
            subset = listed[(page-1)*20:page*20]
            check(links.headings == 1 and links.canonicals == [ORIGIN+url] and
                  links.robots == ['index, follow' if listed else 'noindex, nofollow'], 'Invalid landing metadata '+url)
            check([h for h in links.hrefs if h.startswith('/product/')] == subset, 'Incorrect landing membership '+url)
            check(script(html,'southwest-landing-state') == [row,len(listed),subset], 'Snapshot authority mismatch '+url)
            graph[url] = {h for h in links.hrefs if h == path or h.startswith(path+'/page/')}
            schema = script(html,'southwest-jsonld-landing')
            check(schema['url'] == ORIGIN+url and [item['url'] for item in schema['mainEntity']['itemListElement']] ==
                  [ORIGIN+p for p in subset], 'Incorrect landing schema '+url)
        pending, seen = [path], set()
        while pending:
            current = pending.pop()
            if current not in seen:
                seen.add(current)
                pending.extend(graph[current]-seen)
        check(seen == set(graph),'Unreachable listing page '+path)
    check({f.name for f in root.glob('landing-*.html')} == names-{INVENTORY,*DIRECTORIES},'Extra landing files')
    return names,sitemap


def check_replacement(live, stage, names, reviewed=None):
    existing = {file.name for file in live.glob('landing-*.html')}
    for name in existing:
        file = live/name
        check(FILE.fullmatch(name) and not file.is_symlink() and file.is_file() and MARKER in file.read_bytes(),
              'Unrecognized live landing snapshot')
    obsolete = existing - names
    new_rows = json.loads((stage/INVENTORY).read_bytes())['data']
    def identities(rows):
        return {(r['kind'],str(r['id']),r['slug']) for r in rows}
    previous = live/INVENTORY
    check(not previous.is_symlink(),'Unsafe live landing inventory')
    old_rows = json.loads(previous.read_bytes())['data'] if previous.exists() else []
    check(not existing or previous.is_file(),'Missing live landing inventory')
    # A page count can stay constant even while the catalog loses an entity.
    def membership(root, files):
        result = defaultdict(set)
        for name in files:
            match = FILE.fullmatch(name)
            if match:
                group = '/' + match[1] + '/' + match[2]
                html = (root/name).read_text()
                result[group].update(h for h in Links(html).hrefs if h.startswith('/product/'))
        return result
    old_members = membership(live, existing)
    proposed = membership(stage, names)
    lost_members = any(values - proposed[group] for group,values in old_members.items())
    if obsolete or lost_members or identities(old_rows)-identities(new_rows) or reviewed:
        expected = {"entities": sorted([list(key) for key in identities(new_rows)]),
                    "members": {path: sorted(products) for path,products in proposed.items() if products}}
        check(reviewed and json.loads(Path(reviewed).read_text()) == expected,
              'Landing removal requires --reviewed-landings matching the complete independently reviewed entity list')
    return obsolete
