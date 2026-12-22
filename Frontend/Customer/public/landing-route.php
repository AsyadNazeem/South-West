<?php
declare(strict_types=1);
header('Cache-Control: private, no-store');
header('Content-Type: text/html; charset=utf-8');

function stopLanding(int $status): never {
    http_response_code($status);
    if ($status !== 503) header('X-Robots-Tag: noindex, nofollow');
    if ($status === 503) header('Retry-After: 60');
    $label = $status === 404 ? 'Page not found' : 'Collection temporarily unavailable';
    echo "<!doctype html><html lang=\"en\"><title>$label | South West</title><main><h1>$label</h1><a href=\"/shop\">Browse the Shop</a></main></html>";
    exit;
}
[$requested,$query] = array_pad(explode('?', $_SERVER['REQUEST_URI'], 2), 2, '');
if (!preg_match('~^/(category|brand)/([a-z0-9]+(?:-[a-z0-9]+)*)(?:/page/([1-9][0-9]{0,3}))?/?$~D',$requested,$match)
    || strlen($match[2]) > 120 || (int)($match[3] ?? 1) > 5000) stopLanding(404);
[, $kind, $slug] = $match;
$page = (int)($match[3] ?? 1);
$path = "/$kind/$slug" . ($page === 1 ? '' : "/page/$page");
$origin = 'https://api.southwest.lk';
$port = getenv('SW_PRODUCT_RESOLVER_LOOPBACK_PORT');
if ($port !== false && ctype_digit($port)) $origin = 'http://127.0.0.1:' . $port;
$context = stream_context_create(['http'=>['timeout'=>5,'ignore_errors'=>true,'follow_location'=>0,'header'=>"Accept: application/json\r\n"]]);
$body = @file_get_contents("$origin/api/store/landings/$kind/$slug/$page?preview=1",false,$context,0,2097153);
if ($body === false || strlen($body) > 2097152) stopLanding(503);
$data = json_decode($body,true);
$line = $http_response_header[0] ?? '';
if (preg_match('~^HTTP/\S+ 404\b~',$line) && ($data['success'] ?? null) === false) stopLanding(404);
if (!preg_match('~^HTTP/\S+ 200\b~',$line) || ($data['success'] ?? false) !== true ||
    ($data['entity']['kind'] ?? null) !== $kind || ($data['entity']['slug'] ?? null) !== $slug ||
    !is_int($data['pagination']['totalProducts'] ?? null) || !is_array($data['data'] ?? null)) stopLanding(503);
$total = $data['pagination']['totalProducts'];
if ($total < 0 || $page > max(1,(int)ceil($total/20)) ||
    count($data['data']) !== min(20,max(0,$total-20*($page-1)))) stopLanding(503);
if ($requested !== $path) {
    if (preg_match('/[\x00-\x20\x7f]/',$query)) stopLanding(404);
    header('Location: https://southwest.lk'.$path.($query === '' ? '' : '?'.$query),true,301);
    exit;
}
$trackingOnly = true;
if ($query !== '') {
    $allowed = ['utm_source','utm_medium','utm_campaign','utm_term','utm_content','fbclid','gclid'];
    foreach (explode('&', $query) as $pair) {
        $key = urldecode(explode('=', $pair, 2)[0]);
        if (!in_array($key, $allowed, true)) { $trackingOnly = false; break; }
    }
}
if (!$total || !$trackingOnly) header('X-Robots-Tag: noindex');
$file = __DIR__."/landing-$kind-$slug--$page.html";
if (is_link($file)) stopLanding(503);
$html = is_file($file) ? file_get_contents($file) : false;
$products = [];
foreach ($data['data'] as $p) {
    if (!preg_match('/^[a-z0-9]+(?:-[a-z0-9]+)*$/iD',$p['slug'] ?? '') ||
        !preg_match('/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iD',$p['public_id'] ?? '')) stopLanding(503);
    $products[] = '/product/'.$p['slug'].'-'.$p['public_id'];
}
if ($html !== false && preg_match('~<script id="southwest-landing-state" type="application/json">(.*?)</script>~s',$html,$state)) {
    $snapshot = json_decode($state[1],true);
    if ($snapshot === [$data['entity'],$total,$products]) {
        if (!$trackingOnly) $html = preg_replace('~<meta name="robots" content="[^"]*"\s*/?>~','<meta name="robots" content="noindex, nofollow">',$html,1);
        echo $html;
        exit;
    }
}
// During the interval before coordinated publication, serve current public records.
$shell = @file_get_contents(__DIR__.'/app-shell.html');
if (!$shell || !str_contains($shell,'<div id="app"></div>')) stopLanding(503);
function esc(string $text): string {return htmlspecialchars($text, ENT_QUOTES | ENT_SUBSTITUTE,'UTF-8');}
$entity = $data['entity'];
$name = $entity['name'];
$label = $name.($kind === 'brand' ? ' Products' : '');
$suffix = $page > 1 ? ' – Page '.$page : '';
$title = $label.' in Sri Lanka'.$suffix.' | South West';
$introduction = "Browse $label at South West in Sri Lanka.";
$examples = [];
foreach ($data['data'] as $product) {
    $example = trim($product['item_name']);
    if ($example !== '' && preg_match('/^.{1,70}$/usD', $example) && !in_array($example, $examples, true)) {
        $examples[] = $example;
        if (count($examples) === 2) break;
    }
}
$description = $examples
    ? $introduction . ' Compare ' . implode(' and ', $examples) . '.'
    : (trim(preg_replace('/\s+/u',' ',$entity['description'] ?? '')) ?: $introduction);
$url = 'https://southwest.lk'.$path;
$dir = $kind === 'brand' ? 'Brands' : 'Categories';
$collection = ['@context'=>'https://schema.org','@type'=>'CollectionPage','name'=>$label.$suffix,'url'=>$url];
$crumbs = [['Home','/'],[$dir,'/'.strtolower($dir)],[$name,"/$kind/$slug"]];
if ($page > 1) $crumbs[] = ["Page $page",$path];
$nav = '';
foreach ($crumbs as $i=>[$text,$href]) {
    $nav .= '<a href="'.esc($href).'">'.esc($text).'</a> ';
    $collection['breadcrumb']['itemListElement'][] = ['@type'=>'ListItem','position'=>$i+1,'name'=>$text,'item'=>'https://southwest.lk'.$href];
}
$collection['breadcrumb']['@type'] = 'BreadcrumbList';
$collection['mainEntity'] = ['@type'=>'ItemList','itemListElement'=>[]];
function mediaImage($raw): string {
    if (!is_string($raw) || trim($raw) === '') return '';
    if (str_starts_with($raw,'https://api.southwest.lk/uploads/')) return $raw;
    $relative = ltrim($raw,'/');
    if (preg_match('~(?:[:?#\\\\]|(?:^|/)\.\.(?:/|$))~',$relative)) return '';
    return 'https://api.southwest.lk/'.(str_starts_with($relative,'uploads/') ? $relative : 'uploads/'.$relative);
}
$image = mediaImage($entity['image_url'] ?? '');
$list = '';
foreach ($products as $i=>$href) {
    $text = $data['data'][$i]['item_name'];
    $photo = mediaImage($data['data'][$i]['image'] ?? '');
    $price = $data['data'][$i]['price'] ?? null;
    $currency = $data['data'][$i]['currency'] ?? null;
    $priceLabel = $currency === 'LKR' && is_numeric($price) && is_finite((float)$price) && (float)$price > 0
        ? '<p>LKR '.number_format((float)$price, 2, '.', ',').'</p>' : '';
    $list .= '<li><a href="'.esc($href).'">'.($photo ? '<img loading="lazy" width="96" alt="" src="'.esc($photo).'">' : '').esc($text).'</a>'.$priceLabel.'</li>';
    $collection['mainEntity']['itemListElement'][] = ['@type'=>'ListItem','position'=>$i+1,'url'=>'https://southwest.lk'.$href,'name'=>$text];
}
$pages = '';
$count = max(1,(int)ceil($total/20));
$linkPage = static function(int $n, string $text, string $attr = '') use ($kind,$slug): string {
    $href = "/$kind/$slug".($n === 1 ? '' : "/page/$n");
    return '<a '.$attr.' href="'.esc($href).'">'.esc($text).'</a> ';
};
$block = max(25,(int)ceil(sqrt($count)));
$first = $page - ($page-1)%$block;
if ($page > 1) $pages .= $linkPage($page-1,'Previous','rel="prev"');
for ($n=1; $n<=$count; $n++) {
    if (($n-1)%$block === 0 || ($n >= $first && $n < $first+$block) || $n === $count)
        $pages .= $linkPage($n,(string)$n,$page === $n ? 'aria-current="page"' : '');
}
if ($page < $count) $pages .= $linkPage($page+1,'Next','rel="next"');
$related = '';
foreach ($data['related'] ?? [] as $row) {
    if (($row['kind'] ?? '') === 'category' && preg_match('~^[a-z0-9]+(?:-[a-z0-9]+)*$~D',$row['slug'] ?? ''))
        $related .= '<a href="/category/'.esc($row['slug']).'">'.esc($row['name']).'</a> ';
}
$preview = '<main data-discovery-version="1" data-discovery-path="'.esc($path).'"><nav aria-label="Breadcrumb">'.$nav.'</nav><h1>'.esc($label.$suffix).'</h1>'.($image ? '<img width="96" alt="" src="'.esc($image).'">' : '').
    '<p>'.esc($description).'</p><p>'.$total.' products</p><nav aria-label="Related categories">'.$related.'</nav>'.
    ($total ? '<ul>'.$list.'</ul>' : '<p>No products are available in this collection.</p>').'<nav aria-label="Pagination">'.$pages.'</nav></main>';
$shell = preg_replace('~<title>.*?</title>|<link\s+rel="canonical"[^>]*>|<meta\s+(?:name="(?:description|robots|twitter:(?:title|description|image))"|property="og:(?:title|description|url|image)")[^>]*>~s','',$shell);
$head = '<title>'.esc($title).'</title><link rel="canonical" href="'.esc($url).'">';
foreach ([['name','description',$description],['name','robots',$total && $trackingOnly?'index, follow':'noindex, nofollow'],['property','og:url',$url],['property','og:image',$image ?: 'https://southwest.lk/SWShareImage.png'],['name','twitter:image',$image ?: 'https://southwest.lk/SWShareImage.png'],['property','og:title',$title],['property','og:description',$description],['name','twitter:title',$title],['name','twitter:description',$description]] as [$attr,$key,$value]) $head .= '<meta '.$attr.'="'.$key.'" content="'.esc($value).'">';
$head .= '<script id="southwest-jsonld-landing" type="application/ld+json">'.json_encode($collection,JSON_HEX_TAG|JSON_HEX_AMP).'</script>';
echo str_replace(['</head>','<div id="app"></div>'],[$head.'</head>','<div id="app">'.$preview.'</div>'],$shell);
