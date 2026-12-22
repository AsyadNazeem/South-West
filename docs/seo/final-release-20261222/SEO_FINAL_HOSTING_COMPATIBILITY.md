# Hosting compatibility

Local hosting, inventory and publication checks passed. Actual LiteSpeed, PHP handler, runtime versions and live source checksums are pending fresh authorized operator evidence. Historic hashes in the earlier reports are provenance only. The local public storefront read timed out and the browser research endpoint could not open the public storefront URLs. A separate public API request and private catalogue build succeeded.

From the pinned Customer source on cPanel, collect this read-only evidence before generating a release:

~~~sh
node --version
python3 --version
php --version
LIVE=/home/southwes/public_html
readlink -f /home/southwes/southwest-seo-current
for file in .htaccess product-route.php landing-route.php app-shell.html index.html sitemap.xml robots.txt; do
  test ! -L "$LIVE/$file" && sha256sum "$LIVE/$file" || exit 1
done
sha256sum /home/southwes/southwest-backend/src/services/comboOfferCatalogue.js
PYTHONPATH=tools python3 - "$LIVE" <<'PYTHON'
from hashlib import sha256
from pathlib import Path
from hosting_config import merge_hosting_config
import sys
live = Path(sys.argv[1])
merged = merge_hosting_config((live / '.htaccess').read_bytes(), Path('public/.htaccess').read_bytes())
print(sha256(merged).hexdigest())
PYTHON
~~~

Do not overwrite unfamiliar live configuration. On a rejected merge, obtain the exact current non-secret directives privately and review the semantic difference.
