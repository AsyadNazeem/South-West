# Hosting compatibility

Local hosting, inventory and publication checks passed. The updated merger recognizes the documented payment-result and combo routing hotfixes by comparing exact scoped alternatives against the unchanged pinned storefront rules. The cPanel PHP handler and the reviewed custom 403 block are preserved byte-for-byte; unknown directives fail closed. Actual LiteSpeed, PHP handler, runtime versions and live source checksums are pending fresh authorized operator evidence. Historic hashes in the earlier reports are provenance only. The local public storefront read timed out and the browser research endpoint could not open the public storefront URLs. A separate public API request and private catalogue build succeeded.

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

If the merge fails, privately compare the exact live file with the portable baseline. Send only the redacted directive diff, original file SHA and merger application SHA to the release reviewer.

~~~sh
tmp=$(mktemp "$JOB/live-apache.XXXXXXXX")
cp "$LIVE/.htaccess" "$tmp"
sha256sum "$tmp"
git -C "$REPO" show d477e650a8c6881916c538950150171941237ce8:Frontend/Customer/public/.htaccess > "$JOB/portable.htaccess"
diff -u "$JOB/portable.htaccess" "$tmp" || test "$?" -eq 1
~~~

## Exact production compatibility correction

The supplied diagnostic reconstructed to the exact live SHA-256 `d35464edd11185505faa0e0ae403e4defe318648f0020e7b7ba1673d0cd4728d`. The previous merger reproduces application-hash rejection `cd76783480ba3fa4a889b2eeeb27e278cb2a63cf2af3ed7cf41ee6f282c5b712` on those bytes.

Production moved the payment, combo list/detail and guest-order rewrites above the static route mapping and placed a named, query-aware combo header policy after the 403 Files block. Recognition removes that exact hosting tail, reconstructs the equivalent portable policy and route order for comparison, and verifies the original pinned portable hash. Output uses the candidate's single equivalent combo policy and preserves the physical 403 and PHP handler bytes. Unknown edits, duplicated policies and other placements fail closed. Expected merged SHA-256 `fa354122c7a44420a4a1eaf2788171b25400169ce72a38f7957a132b83cebdcf`.

Run this read-only check from the private cPanel Git repository after fetching the corrected release. The check imports both merger and candidate directly from the approved Git object. It creates no release files and never changes the document root.

~~~sh
REPO=/home/southwes/southwest-production-reconciliation
: "${APPROVED_SHA:?Set the exact corrected release commit from the handoff}"
PYTHONDONTWRITEBYTECODE=1 python3 - "$REPO" "$APPROVED_SHA" <<'PYTHON'
from hashlib import sha256
from pathlib import Path
from subprocess import check_output
import sys

repo, commit = sys.argv[1:]
def blob(path):
    return check_output(["git", "-C", repo, "show", f"{commit}:Frontend/Customer/{path}"])

live = Path("/home/southwes/public_html/.htaccess")
if not live.is_file() or live.is_symlink():
    raise SystemExit("Unexpected live .htaccess file type")
old, candidate = live.read_bytes(), blob("public/.htaccess")
if sha256(old).hexdigest() != "d35464edd11185505faa0e0ae403e4defe318648f0020e7b7ba1673d0cd4728d":
    raise SystemExit("Live .htaccess drifted; stop for a fresh review")
if sha256(candidate).hexdigest() != "6cca4cc476482e7be833a35e6d9040e82f6b0caaa30733203503c18bbc83ae1c":
    raise SystemExit("Wrong candidate .htaccess")
scope = {}
exec(compile(blob("tools/hosting_config.py"), "hosting_config.py", "exec"), scope)
checksum = sha256(scope["merge_hosting_config"](old, candidate)).hexdigest()
if checksum != "fa354122c7a44420a4a1eaf2788171b25400169ce72a38f7957a132b83cebdcf":
    raise SystemExit("Unexpected merged .htaccess digest")
print("Merged .htaccess SHA-256:", checksum)
PYTHON
~~~
