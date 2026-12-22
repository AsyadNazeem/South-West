> Historical recovery evidence. For current production configuration and acceptance, see the reconciliation reports.

# Isolated LiteSpeed rehearsal

Status is **BLOCKED** pending an isolated LiteSpeed vhost with the same handler, rule ordering, overrides and HTTPS proxy configuration as production. Local Apache PHP tests are separate evidence. LiteSpeed documents different rewrite termination behavior for the L flag in cPanel, so test the protected paths on the matching server. [LiteSpeed cPanel migration FAQ](https://docs.litespeedtech.com/lsws/cp/cpanel/switch-apache/)

## Read-only cPanel preflight

From the approved candidate Customer source, set CUSTOMER_DOCUMENT_ROOT to the exact document root confirmed in cPanel. Print to the private operator terminal only.

```sh
test -n "$CUSTOMER_DOCUMENT_ROOT" && test -d "$CUSTOMER_DOCUMENT_ROOT"
for file in .htaccess product-route.php landing-route.php app-shell.html index.html sitemap.xml; do
  test ! -L "$CUSTOMER_DOCUMENT_ROOT/$file" || exit 1
  test -f "$CUSTOMER_DOCUMENT_ROOT/$file" || exit 1
  sha256sum "$CUSTOMER_DOCUMENT_ROOT/$file"
done
PYTHONPATH=tools python3 - "$CUSTOMER_DOCUMENT_ROOT" <<'PY'
import hashlib, sys
from pathlib import Path
from hosting_config import merge_hosting_config
root = Path(sys.argv[1])
merged = merge_hosting_config((root / '.htaccess').read_bytes(), Path('public/.htaccess').read_bytes())
print('Reviewed merge', hashlib.sha256(merged).hexdigest())
PY
```

A rejection requires a redacted directive comparison against the [checksum audit](SEO_GATEWAY_CHECKSUM_AUDIT.md). Keep the live handler and existing ownership controls.

## Rehearsal

1. Seed a private disposable vhost from the exact approved baseline and a representative catalogue. Apply the same PHP 8.4 handler and TLS/HTTPS flags. Restrict egress and point the PHP resolver at the isolated catalogue fixture with SW_PRODUCT_RESOLVER_LOOPBACK_PORT.
2. Run the existing inventory, prepare and restore-preview commands in the [deployment runbook](SEO_PRODUCTION_DEPLOYMENT.md). Compare exact byte manifests, cPanel handler, protected files and recovery inventory. Stage assets and gateways before the merged rules in the isolated vhost.
3. Pin all requests to the isolated address. Verify routing and fallback with synthetic parameters. Do not follow redirects to production.

```sh
test -n "$REHEARSAL_IP" || exit 1
curl --resolve "southwest.lk:443:$REHEARSAL_IP" -sS -D - -o /dev/null 'https://southwest.lk/cart/?token=opaque%2Bvalue'
curl --resolve "southwest.lk:443:$REHEARSAL_IP" -sS -D - 'https://southwest.lk/offers?brand=1'
curl --resolve "southwest.lk:443:$REHEARSAL_IP" -sS -D - -o /dev/null 'https://southwest.lk/combo-offers/nonexistent'
curl --resolve "southwest.lk:80:$REHEARSAL_IP" -sS -D - -o /dev/null 'http://southwest.lk/shop?utm_source=fixture'
curl --resolve "southwest.lk:443:$REHEARSAL_IP" -sS -D - -o /dev/null 'https://southwest.lk/payment-result?ref=masked%2Ftest&status=fixture'
```

Include known/unknown combo and product, variant snapshot and invalid variant, direct variant inventory denial, both landing gateways, both hosts, filtered Shop/Offers, encoded auth URLs and ErrorDocument. Assert status, robots, canonical and raw redirect query. Check no published files are shared with the media, Admin or API roots. Run the existing scheduled dry-run and rehearse rollback. Record LiteSpeed version, HTTP evidence, backup inventory and operator signoff before production approval.

The locally exercised Apache gateway reported PHP CGI 8.3.7. PHP source also linted under local PHP CLI. The production PHP 8.4 handler and LiteSpeed rewrite/environment propagation still require the isolated rehearsal, including the www product gateway case.
