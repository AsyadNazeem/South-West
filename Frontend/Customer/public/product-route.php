<?php
declare(strict_types=1);

// Only the product identity crosses the origin boundary. Cookies, query parameters
// and request headers stay on the Customer origin.
header('Cache-Control: private, no-store');
function stopProduct(int $status): never {
    http_response_code($status);
    if ($status !== 503) header('X-Robots-Tag: noindex, nofollow');
    header('Content-Type: text/html; charset=utf-8');
    if ($status === 503) header('Retry-After: 60');
    $label = match ($status) {
        410 => 'Product permanently retired',
        503 => 'Product temporarily unavailable',
        default => 'Page not found',
    };
    echo "<!doctype html><html lang=\"en\"><title>$label | South West</title><main><h1>$label</h1><a href=\"/shop\">Browse the Shop</a></main></html>";
    exit;
}

$uuid = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}';
$token = '[a-z0-9]+(?:-[a-z0-9]+)*-' . $uuid;
[$requested, $query] = array_pad(explode('?', $_SERVER['REQUEST_URI'], 2), 2, '');
if (!preg_match("~^/product/($token)(?:/index\\.html|\\.html)?/*$~iD", $requested, $m)
    || strlen($m[1]) > 228) stopProduct(404);

$context = stream_context_create(['http' => [
    'timeout' => 5, 'follow_location' => 0, 'header' => "Accept: application/json\r\n",
]]);
// A hosting operator may explicitly route to the local API worker instead.
$origin = 'https://southwest.lk';
if (ctype_digit((string)getenv('SW_PRODUCT_RESOLVER_LOOPBACK_PORT'))) {
    $origin = 'http://127.0.0.1:' . getenv('SW_PRODUCT_RESOLVER_LOOPBACK_PORT');
}
$json = @file_get_contents($origin . '/api/store/products/resolve/' . $m[1], false, $context, 0, 4096);
if ($json === false || !preg_match('~^HTTP/\S+ 200\b~', $http_response_header[0] ?? '')) stopProduct(503);
$result = json_decode($json, true);
$status = $result['status'] ?? 503;
if ($status === 404 || $status === 410) stopProduct($status);
$path = $result['path'] ?? '';
if (!is_string($path) || !preg_match("~^/product/$token$~iD", $path) || strlen($path) > 237) stopProduct(503);
$normalize = ($_SERVER['SW_PRODUCT_NORMALIZE'] ?? $_SERVER['REDIRECT_SW_PRODUCT_NORMALIZE'] ?? '') === '1';
if ($status === 301 || ($status === 200 && ($requested !== $path || $normalize))) {
    if (preg_match('/[\x00-\x20\x7f]/', $query) || ($status === 301 && $path === $requested)) stopProduct(503);
    header('Location: https://southwest.lk' . $path . ($query === '' ? '' : '?' . $query), true, 301);
    exit;
}
if ($status !== 200 || $path !== '/product/' . $m[1]) stopProduct(503);
$file = __DIR__ . $path . '.html';
if (is_link($file) || is_link(__DIR__ . '/product')) stopProduct(503);
if (!is_file($file)) {
    // A new canonical can be requested before the next snapshot refresh.
    $shell = @file_get_contents(__DIR__ . '/app-shell.html');
    if ($shell === false || !is_string($result['name'] ?? null) || !is_numeric($result['price'] ?? null)) stopProduct(503);
    $name = htmlspecialchars($result['name'], ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
    $price = number_format((float)$result['price'], 2);
    $shell = preg_replace('~<title>.*?</title>~s', '', $shell, 1);
    $shell = str_replace('</head>', '<title>' . $name . ' | South West</title><link rel="canonical" href="https://southwest.lk' . $path . '"></head>', $shell);
    echo str_replace('<div id="app"></div>', '<div id="app"><main><h1>' . $name . '</h1><p>LKR ' . $price . '</p><a href="/shop">Shop</a></main></div>', $shell);
    exit;
}
if (!is_readable($file)) stopProduct(503);
header('Content-Type: text/html; charset=utf-8');
readfile($file);
