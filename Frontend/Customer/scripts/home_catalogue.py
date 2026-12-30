"""Replace only the owned catalogue block in the published homepage."""
from html import escape

START = b"<!-- southwest-home-catalogue:start -->"
END = b"<!-- southwest-home-catalogue:end -->"


def replace_catalogue(page, highlights, products, landings):
    if page.count(START) != 1 or page.count(END) != 1 or page.find(START) >= page.find(END):
        raise ValueError("Invalid homepage catalogue boundaries")
    if not isinstance(highlights, list) or len(highlights) > 12:
        raise ValueError("Invalid homepage catalogue list")
    allowed = set(products) | set(landings)
    seen, links = set(), []
    for pair in highlights:
        if not isinstance(pair, list) or len(pair) != 2 or not all(isinstance(value, str) for value in pair):
            raise ValueError("Invalid homepage catalogue link")
        path, label = pair
        if path not in allowed or not label.strip() or path in seen:
            raise ValueError("Invalid homepage catalogue destination")
        seen.add(path)
        links.append(f'<a href="{escape(path)}">{escape(label)}</a>')
    fragment = ('<section data-home-catalogue><h2>Explore the catalogue</h2>'
                '<nav aria-label="Catalogue highlights">' + ' '.join(links) + '</nav></section>') if links else ''
    return page.split(START, 1)[0] + START + fragment.encode() + END + page.split(END, 1)[1]
