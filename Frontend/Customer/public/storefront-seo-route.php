<?php
declare(strict_types=1);
header('Content-Type: text/html; charset=utf-8');
header('Cache-Control: private, no-store');

function seoEscape(string $text): string {
    return htmlspecialchars($text, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
}

function seoCatalog(string $path): array {
    $origin = 'https://api.southwest.lk';
    $port = getenv('SW_PRODUCT_RESOLVER_LOOPBACK_PORT');
    if ($port !== false && ctype_digit($port)) $origin = 'http://127.0.0.1:' . $port;
    $context = stream_context_create(['http' => ['timeout' => 3, 'ignore_errors' => true,
        'follow_location' => 0, 'header' => "Accept: application/json\r\n"]]);
    $raw = @file_get_contents($origin . '/api/store/' . $path, false, $context, 0, 2097153);
    preg_match('~^HTTP/\S+ (\d{3})\b~', $http_response_header[0] ?? '', $match);
    if ($raw === false || strlen($raw) > 2097152) return [0, null];
    return [(int)($match[1] ?? 0), json_decode($raw, true)];
}

function seoShell(string $file, int $status = 200, ?callable $transform = null): never {
    $html = @file_get_contents(__DIR__ . '/' . $file);
    if ($html === false) {
        http_response_code(503);
        header('Retry-After: 60');
        exit;
    }
    http_response_code($status);
    echo $transform ? $transform($html) : $html;
    exit;
}

[$path, $query] = array_pad(explode('?', $_SERVER['REQUEST_URI'] ?? '', 2), 2, '');
if ($path === '/combo-offers' || str_starts_with($path, '/combo-offers/')) {
    header('X-Robots-Tag: noindex, follow');
    if (!preg_match('~^/combo-offers(?:/([a-z0-9]+(?:-[a-z0-9]+)*))?/?$~D', $path, $match)) seoShell('404.html', 404);
    $slug = $match[1] ?? '';
    if (strlen($slug) > 191) seoShell('404.html', 404);
    if ($slug !== '') {
        [$status, $data] = seoCatalog('combo-offers/' . rawurlencode($slug));
        if ($status === 404 && in_array($data['message'] ?? '', ['Combo offer not found.', 'Combo offers are unavailable.'], true)) seoShell('404.html', 404);
    }
    // Storefront remains operational on a catalogue outage; noindex still applies.
    seoShell('utility-shell.html', 200, static fn(string $html): string =>
        preg_replace('~<meta name="robots" content="[^"]*"\s*/?>~', '<meta name="robots" content="noindex, follow">', $html, 1) ?? $html);
}
if ($path !== '/offers') seoShell('404.html', 404);
if ($query !== '') {
    foreach (explode('&', $query) as $pair) {
        if (!in_array(urldecode(explode('=', $pair, 2)[0]),
            ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'gclid', 'fbclid'], true)) {
            header('X-Robots-Tag: noindex, nofollow');
            seoShell('offers.html', 200, static fn(string $html): string =>
                preg_replace('~<meta name="robots" content="[^"]*"\s*/?>~', '<meta name="robots" content="noindex, nofollow">', $html, 1) ?? $html);
        }
    }
}

[$status, $response] = seoCatalog('products?paginate=1&limit=20&sort=relevance&order=stable&offers=1');
if ($status !== 200 || ($response['success'] ?? null) !== true || !is_array($response['data'] ?? null)) {
    // Keep the existing Vue entry point and avoid publishing guessed prices.
    seoShell('offers.html');
}
$cards = '';
foreach (array_slice($response['data'], 0, 20) as $product) {
    if (!is_array($product)) continue;
    $slug = $product['slug'] ?? '';
    $id = $product['public_id'] ?? '';
    $name = $product['item_name'] ?? '';
    $price = $product['price'] ?? $product['selling_price'] ?? null;
    if (!is_string($slug) || !is_string($id) || !is_string($name) || $name === '' || !is_numeric($price) || !is_finite((float)$price) || (float)$price <= 0 ||
        ($product['currency'] ?? null) !== 'LKR' ||
        !preg_match('~^[a-z0-9]+(?:-[a-z0-9]+)*$~iD', $slug) ||
        !preg_match('~^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$~iD', $id)) continue;
    $image = $product['image_url'] ?? $product['image'] ?? $product['images'][0] ?? null;
    if (is_array($image)) $image = $image['url'] ?? $image['file_path'] ?? null;
    if (is_string($image) && preg_match('~^/?uploads/[a-zA-Z0-9_./%-]+$~D', $image) && !str_contains($image, '..')) {
        $image = 'https://api.southwest.lk/' . ltrim($image, '/');
    }
    $photo = is_string($image) && preg_match('~^https://api\.southwest\.lk/uploads/[a-zA-Z0-9_./%-]+$~D', $image)
        ? '<img width="96" height="96" loading="lazy" src="' . seoEscape($image) . '" alt="' . seoEscape($name) . '">' : '';
    $stock = is_numeric($product['available_quantity'] ?? null)
        ? ((int)$product['available_quantity'] > 0 ? ' · In stock' : ' · Out of stock') : '';
    $cards .= '<li><a href="/product/' . seoEscape($slug . '-' . $id) . '">' . $photo .
        seoEscape($name) . '</a><p>LKR ' . number_format((float)$price, 2) . $stock . '</p></li>';
}
if ($cards === '' && $response['data'] !== []) seoShell('offers.html');
$initial = '<main class="storefront-container" data-static-listing-preview data-discovery-version="1" data-discovery-path="/offers"><nav aria-label="Breadcrumb"><a href="/">Home</a> / Offers</nav>' .
    '<h1>Special Offers</h1><p>Explore products with active discounts and special prices.</p>' .
    ($cards === '' ? '<p>No current product offers are available.</p>' : '<ul class="seo-preview-grid">' . $cards . '</ul>') .
    '<p><a href="/categories">Browse categories</a> · <a href="/shop">Shop all products</a></p></main>';
seoShell('offers.html', 200, static fn(string $html): string =>
    preg_replace_callback('~<main\\b[^>]*data-static-listing-preview[^>]*>[\\s\\S]*?</main>~', static fn(): string => $initial, $html, 1) ?? $html);
