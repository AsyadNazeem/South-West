"""Reconcile internal variant snapshots against the staged parent catalog."""
from hashlib import sha256
import json
import re
import stat
from pathlib import Path
from html.parser import HTMLParser
from shop_crawl import Links, ORIGIN

PARENT = re.compile(r'[a-z0-9]+(?:-[a-z0-9]+)*-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}', re.I | re.ASCII)
ID = re.compile(r'[1-9][0-9]{0,19}', re.ASCII)


def require(condition, message):
    if not condition:
        raise ValueError(message)


class EmbeddedData(HTMLParser):
    """Read the actual script elements, rejecting duplicate IDs and wrong types."""
    TYPES = {'southwest-product-data': 'application/json',
             'southwest-jsonld-product': 'application/ld+json'}

    def __init__(self, html):
        super().__init__()
        self.values = {}
        self.current = None
        self.feed(html)
        self.close()
        require(self.current is None, 'Unclosed embedded data script')

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        identifier = attrs.get('id')
        if identifier not in self.TYPES:
            return
        require(tag == 'script' and attrs.get('type') == self.TYPES[identifier]
                and identifier not in self.values, 'Invalid or duplicate embedded data: ' + identifier)
        self.current = identifier
        self.values[identifier] = []

    def handle_data(self, data):
        if self.current is not None:
            self.values[self.current].append(data)

    def handle_endtag(self, tag):
        if tag == 'script':
            self.current = None

    def read(self, identifier, required=True):
        if identifier not in self.values and not required:
            return None
        require(identifier in self.values, 'Missing embedded data: ' + identifier)
        def reject_constant(value):
            raise ValueError('Invalid JSON constant: ' + value)
        result = json.loads(''.join(self.values[identifier]), parse_constant=reject_constant)
        require(isinstance(result, dict), 'Invalid embedded JSON object: ' + identifier)
        return result


def variant_id(value):
    require(type(value) is str or (type(value) is int and 0 < value <= 9007199254740991), 'Unsafe variant ID')
    value = str(value)
    require(ID.fullmatch(value), 'Invalid variant ID')
    return value


def active_variants(data):
    require(isinstance(data, list) and all(isinstance(v, dict) for v in data), 'Invalid variant inventory')
    result = {}
    for variant in data:
        if variant.get('is_active') in (False, 0, '0'):
            continue
        key = variant_id(variant.get('id'))
        require(key not in result, 'Duplicate active variant ID')
        result[key] = variant
    return result


def scan_variants(root, public=False):
    tree = root / 'product-variants'
    if not tree.exists() and not tree.is_symlink():
        return set()
    require(tree.is_dir() and not tree.is_symlink(), 'Unsafe variant root')
    if public:
        require(stat.S_IMODE(tree.stat().st_mode) == 0o755, 'Incorrect variant root permissions')
    names = set()
    for parent in tree.iterdir():
        require(not parent.is_symlink() and parent.is_dir() and PARENT.fullmatch(parent.name) and len(parent.name) <= 228, 'Unsafe variant directory')
        if public:
            require(stat.S_IMODE(parent.stat().st_mode) == 0o755, 'Incorrect variant directory permissions')
        for file in parent.iterdir():
            require(not file.is_symlink() and file.is_file() and file.suffix == '.html' and ID.fullmatch(file.stem) and file.stat().st_size, 'Unsafe variant snapshot')
            if public:
                require(stat.S_IMODE(file.stat().st_mode) == 0o644, 'Incorrect variant snapshot permissions')
            names.add(file.relative_to(root).as_posix())
    return names


def validate_variant_inventory(root, products):
    """Return exact candidate paths and records for the shared JS offer validator."""
    tree = root / 'product-variants'
    names = scan_variants(root)
    if not tree.exists():
        return names, []
    expected = {}
    for name in sorted(products):
        parent = Path(name).stem
        require(name == f'product/{parent}.html' and PARENT.fullmatch(parent) and len(parent) <= 228, 'Invalid parent snapshot path')
        file = root / name
        require(file.is_file() and not file.is_symlink(), 'Unsafe parent snapshot')
        payload = EmbeddedData(file.read_text()).read('southwest-product-data')
        require(payload['product']['path'] == '/product/' + parent, 'Parent identity mismatch')
        for key, variant in active_variants(payload['variants']).items():
            expected[f'product-variants/{parent}/{key}.html'] = (payload, variant, key)
    require(names == set(expected), 'Variant inventory differs: ' + str(sorted(names ^ set(expected))))
    records = []
    for name, (payload, variant, key) in sorted(expected.items()):
        html = (root / name).read_text()
        embedded = EmbeddedData(html)
        require(json.dumps(embedded.read('southwest-product-data'), sort_keys=True) == json.dumps(payload, sort_keys=True), 'Variant embedded catalog mismatch: ' + name)
        url = ORIGIN + payload['product']['path']
        links = Links(html)
        require(links.canonicals == [url] and links.robots == ['noindex, nofollow'], 'Invalid variant metadata: ' + name)
        schema = embedded.read('southwest-jsonld-product', required=False)
        records.append(dict(product=payload['product'], variants=payload['variants'], url=url, schema=schema, selectedVariant=variant, explicitVariantId=key))
    return names, records


def variant_paths_by_identity(names):
    """Index scanned paths by stable parent UUID and variant ID."""
    result = {}
    parents = {}
    for name in sorted(names):
        path = Path(name)
        identity = (path.parent.name[-36:].lower(), path.stem)
        require(parents.setdefault(identity[0], path.parent.name) == path.parent.name,
                "Ambiguous stable product identity: " + name)
        require(identity not in result, "Ambiguous stable variant identity: " + name)
        result[identity] = name
    return result


def embedded_migration_identity(root, name, identity):
    """Check the old or new snapshot actually represents its named variant."""
    path = Path(name)
    data = (root / path).read_bytes()
    html = data.decode("utf-8")
    embedded = EmbeddedData(html)
    payload = embedded.read('southwest-product-data')
    product = payload['product']
    uuid, key = identity
    parent = path.parent.name
    product_id = variant_id(product.get('id'))
    require(isinstance(product.get('public_id'), str) and product['public_id'].lower() == uuid
            and product.get('slug') == parent[:-37] and product.get('path') == '/product/' + parent,
            "Migration snapshot parent identity mismatch: " + name)
    require(key in active_variants(payload['variants']), "Migration snapshot missing active variant: " + name)
    url = ORIGIN + product['path']
    links = Links(html)
    offer = embedded.read('southwest-jsonld-product').get('offers')
    require(links.canonicals == [url] and links.robots == ['noindex, nofollow']
            and isinstance(offer, dict) and offer.get('url') == url + '?variant=' + key,
            "Migration snapshot selected variant mismatch: " + name)
    return product_id, sha256(data).hexdigest()


def review_variant_migrations(live, stage, previous, proposed, approval, reviewed_catalog, catalog):
    """Authorize exact path moves only, after both inventories were safely scanned."""
    previous_by_id = variant_paths_by_identity(previous)
    proposed_by_id = variant_paths_by_identity(proposed)
    retired = previous - proposed
    if not retired and approval is None:
        return []
    require(retired and approval is not None, "Variant removal requires a current --reviewed-variant-migrations file")
    require(reviewed_catalog is not None, "Variant migration requires --reviewed-catalog")
    approved_catalog = json.loads(reviewed_catalog.read_text())
    require(isinstance(approved_catalog, list) and all(isinstance(path, str) for path in approved_catalog)
            and len(approved_catalog) == len(catalog) and set(approved_catalog) == catalog,
            "Independently reviewed catalog differs from proposed catalog")
    moves = []
    old_hashes = {}
    for identity, old in previous_by_id.items():
        if old not in retired:
            continue
        new = proposed_by_id.get(identity)
        require(new is not None, "Stable variant removed or replacement missing: " + old)
        old_id, old_hashes[old] = embedded_migration_identity(live, old, identity)
        require(embedded_migration_identity(stage, new, identity)[0] == old_id,
                "Cross-product variant migration: " + old)
        require('/product/' + Path(new).parent.name in catalog, "Replacement parent absent from reviewed catalog")
        moves.append({"from": old, "to": new, "product_uuid": identity[0], "variant_id": identity[1]})
    document = json.loads(approval.read_text())
    require(isinstance(document, dict) and set(document) == {"version", "migrations"}
            and type(document["version"]) is int and document["version"] == 1
            and isinstance(document["migrations"], list) and len(document["migrations"]) == len(moves)
            and all(move in document["migrations"] for move in moves),
            "Reviewed variant migration inventory differs from exact current moves")
    return [dict(move, before_sha256=old_hashes[move["from"]]) for move in moves]
