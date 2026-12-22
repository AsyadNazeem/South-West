> Historical recovery evidence. For current production configuration and acceptance, see the reconciliation reports.

# Phase 3 production baseline compatibility

**Activation is blocked.** This report uses the operator-reported production hashes. The review overlay applies and reverses against the recorded approved Customer CAPI release, 8abb3166a669ca7a8cfcce59efefd3a2cb467494. The active cookie UI deployment has no identified Git reference in the available repository. The overlay is for review and reconciliation. It is not a production build or publish payload.

## Compatibility

| Component | Production value | Expected approved baseline or candidate | Result and action |
|---|---|---|---|
| .htaccess | a40b6a2a6c4c40d4309d785c2b57cf32b0ca258782607d4cf6c2f414086c24cd | Approved Git rules prefix 5f46031a90997e88358603e6e07ee705e55f1a2493ae7e7a5b4db14e2f90de7b. Phase 2 simulated full cPanel baseline 2ee24a7ea4e4329622c51078010ec6783269e0cfdb8f4bc53ca46ed99431a2cb. Candidate rules 5c823f1d92c1f8839c6ab3229b5102c3ae33564fc81e9abf98b3a53fa98b790e | Full-file mismatch. Git excludes host-owned directives. Hash alone cannot establish whether the actual prefix is approved. Run the exact merge check below with the reported full hash and record the merged SHA. Keep the cPanel handler and any approved error block |
| product-route.php | 60d3e6ab0d9d7600ef7348c272f3d0c7b1ff2cd4e0976d08018b08a683f00149 | Same in ecf3116, 8abb316 and the fixture candidate | Exact match. Preserve bytes and variant behavior |
| landing-route.php | fc6b94e33fab7a3e67e874b90faa7bcaa417ba7a446e9103eef7077226467019 | Exact source in ecf3116 and 8abb316. The candidate is 8bd4ec5984445b7fdbfd1e383af7de9d582d7058109cb885f1755be2dfe837bc | Exact historical match. The checked transition allows only these before/after bytes |
| app-shell.html | e1657ee0e17aed38880b5fc24e77b8ddcc9fbacc62a570a56d840ad58d7b5e35 | Generated output, Phase 2 fixture c79be2a6880fc5bf05f595070818dbf1b045329ecaf85c79e30a27e7d67bf2b7 | Expected artifact difference. Preserve and back up the active shell. Verify the new build, asset graph and publisher source marker together |
| index.html | df173f9dba91e1ec67707719663f81a19755db71fccadb158bec7d2e341d8d78 | Generated output, fixture c5223fa90dc083279549ccbf93130beca2b6ce04e02e12373dc642994fd806cf | Expected artifact difference. Build from the reconciled cookie UI source. Check initial HTML, assets, cookie behavior and rollback |
| sitemap.xml | c02c3ff17d15c7082653b27977f7ec9cd73eb079903d587e9542e069ff01fb27 | Historical checked-in seed b545aa0a3e27e1440500e0224e0c553a344ab1faff625006e87a5c43987e0597; fixture fcb215cc387ec9a00a40d5ff912514de615364752731fa2ef5bcfa3c9966878b | Generated catalogue difference. Compare URL membership with independent current public catalogue data. Never promote the checked-in seed or the fixture sitemap |
| robots.txt | eab7df9f462bd5d8309e70afe4d1f5cd33c73f2e705f28dba84a406c44d98c2e | Exact Git and fixture value | Match. Outside this payload |
| Backend combo service | 9412e50a7ad98526f5a303715f1f9a9e73492d871aeeb9c2901f0f2ff4226346 | Exact Git base at 8abb316 | Match. Overlay SHA-256 f873dbd6d52dba4eca71a4b8a6d7d571ad56c92c8789b8fc1bc1421df5e4093c changes one line to add show_on_homepage only for featured queries. No price, stock, cart or settlement change |
| Customer cookie UI | Active release southwest-cookie-ui-release.BIISE6uI | Last identifiable Git consent component a278e7dc3d3cab530a3c0456dfa7440923c90daf456483f308b70ce7ae035b2e at 8abb316 | Unverified active bytes. Inspect checksums/source below before building. The original workspace's copy is older and is excluded |
| CAPI and Pixel | Enabled, external_id_ua, Graph v26.0 | Preserve reported live values and current worker/consent/browser code | No changes in overlay to those files. Approved Git's Purchase and measurement tests passed. Current live cookie/analytics integration still needs verification in the isolated rehearsal |
| Meta feeds | Both CSVs 925fce4e63da0ed2295b72856d119a7e4ea6f9a7f43fa134f96151230bbfb28b | Production-owned files. Outside the approved Customer payload | Preserve both. Verify relative paths, permissions and these hashes before and after rehearsal |
| Runtime | Node 26.15.1, Python 3.12.16, PHP 8.4.29 CLI, LiteSpeed/cPanel | Phase 2 local Node 22.21.1, Python 3.12.3, PHP 8.4.1 CLI and Apache/PHP CGI 8.3.7 | Different from local. Exercise with matching LiteSpeed and the actual vhost PHP handler, which CLI version alone doesn't prove |

## Package and verification

- Review archive — `/private/tmp/sw-seo3-candidate/southwest-seo-phase3-review-overlay.tar.gz`, 24,899 bytes.
- SHA-256 — `55c8621a5bfceb4261a5407d755aa4d2d3cddbca7e2dadf01c5877c75a68d915`.
- Exact content inventory — `/private/tmp/sw-seo3-candidate/inventory.json`. Thirty paths with exact before/after SHA-256 values and byte sizes. Archive members are README.txt, candidate.patch and inventory.json.
- A clean 8abb316 source export accepted the patch and its reverse. All 30 after-images matched. Hosting/inventory 42/42, recovery 9/9, and targeted Customer 24 passed with two opt-in fixture tests skipped. This proves preservation on the recorded Git base only.
- Source pack is the explicit union of Phase 1 and Phase 2 implementation paths. The validation applied reviewed before-images in a clean Git export. Cookie UI, analytics, Pixel iframe, checkout/result clients, Backend CAPI service, outbox worker, PAYable, lockfiles and environment are absent from the patch. Verify that same property after any reconciliation.
- Test sources contain fixture inputs for tests. The archive has no generated HTML, catalogue snapshots, feed data, dependencies, credentials or environment files. A deployable payload must come from a fresh build of reconciled source against the real read-only catalogue, with an independently verified inventory. Never reuse the Phase 2 fixture candidate, tmp catalogue preload or rehearsal dist as production artifacts.

### Protected directories

The existing preparation tool creates explicit payload, backup and recovery manifests. Scheduled publication and recovery resolve only recognised snapshot paths, the sitemap and the homepage. Neither mechanism owns feeds or media.southwest.lk. Verified their absence from every key in the Phase 2 rehearsal payload (1,002 paths) and backup (881 paths). Check both manifest keys and relative file paths before any approved use. The repository does not implement full-root copying or cleanup. Avoid any full-root deletion or mirroring for activation, backup or rollback, including rsync --delete. Preserve /home/southwes/public_html/feeds, /home/southwes/public_html/media.southwest.lk, both CSVs, catalog images and their symlink targets. Keep all six scheduled workers, lock paths and the SEO source pointer unchanged.

### Storage

Measured allocated rehearsal sizes, not hosting quota claims.

| Item | KiB |
|---|---:|
| Reconciled-scale Backend and Customer source export | 24,424 |
| Backend and Customer dependencies | 260,544 |
| Generated Customer output | 29,404 |
| Rehearsal document root of equivalent size | 29,404 |
| Guarded publication payload | 15,444 |
| Backup | 13,848 |
| Independent rollback preview | 13,848 |
| Total | 386,916 (about 378 MiB) |

Reserve **at least 1 GiB** for the measured layout plus installation caches, transient output, filesystem blocks and margin. Before upload compare available disk and quota to actual staging sizes. On cPanel use `df -Pk /home/southwes`, `df -Pi /home/southwes`, `quota -s` and `du -sk --exclude=feeds --exclude=media.southwest.lk /home/southwes/public_html` for a conservative read-only upper bound. Add actual source/dependency/output, one rehearsal root, one payload, backup and rollback copy and at least 25% headroom if this exceeds the estimate. Do not count existing protected media as a release copy.

## Operator commands

### 1. Verify active source without exposing environment or customer records

Run on cPanel. Return only versions, checksums and the pointer target first. Request content only for mismatched source code or the Apache file if the exact merge check rejects it. The shell variables below are known paths, with quoting retained.

```sh
src=/home/southwes/southwest-cookie-ui-release.BIISE6uI/Frontend/Customer
readlink -f /home/southwes/southwest-seo-current
node --version
python3 --version
php --version | head -1
git -C "$src" rev-parse HEAD 2>/dev/null || true
(cd "$src" && sha256sum --   src/components/AnalyticsConsent.vue src/services/analytics.js src/services/metaPixel.js   public/meta-measurement.js public/meta-measurement.html src/pages/footer/PrivacyPolicy.vue   src/main.js src/App.vue src/style.css package-lock.json index.html)
(cd /home/southwes/southwest-backend && sha256sum --   src/services/comboOfferCatalogue.js src/services/metaPurchase.js scripts/meta-purchase-outbox.js)
```

If any consent or analytics hashes differ, retrieve only those named source files from the active Customer source using an authorised private SSH connection. For example run from the local machine into a private directory, replacing the approved SSH alias and selecting only a mismatched file.

```sh
umask 077
mkdir -p "$HOME/southwest-seo3-review"
ssh "$SSH_TARGET" 'cat -- /home/southwes/southwest-cookie-ui-release.BIISE6uI/Frontend/Customer/src/components/AnalyticsConsent.vue'   > "$HOME/southwest-seo3-review/AnalyticsConsent.vue"
```

For an Apache-only mismatch a local comparison needs only `ssh "$SSH_TARGET" 'cat -- /home/southwes/public_html/.htaccess'` captured to the private review directory. Treat it as configuration. Never retrieve .env files, credentials, account records or full production directories for this review.

### 2. Upload and verify the review overlay privately

Run only when authorised by the hosting operator. These commands stage a review outside public_html. They do not activate it.

```sh
pkg=southwest-seo-phase3-review-overlay.tar.gz
ssh "$SSH_TARGET" 'umask 077; mkdir -p /home/southwes/southwest-releases/seo-phase3-review; chmod 700 /home/southwes/southwest-releases/seo-phase3-review'
scp "/private/tmp/sw-seo3-candidate/$pkg" "/private/tmp/sw-seo3-candidate/$pkg.sha256"   "$SSH_TARGET:/home/southwes/southwest-releases/seo-phase3-review/"
```

On cPanel validate the out-of-band digest before extraction.

```sh
umask 077
cd /home/southwes/southwest-releases/seo-phase3-review
printf '%s\n' '55c8621a5bfceb4261a5407d755aa4d2d3cddbca7e2dadf01c5877c75a68d915  southwest-seo-phase3-review-overlay.tar.gz' | sha256sum -c -
tar -tzf southwest-seo-phase3-review-overlay.tar.gz
mkdir review
tar -xzf southwest-seo-phase3-review-overlay.tar.gz --no-same-owner --no-same-permissions -C review
```

Apply only to a private source staging directory supplied from the verified active release and matching Backend source. Check every before-image against inventory.json. If any changed path differs, reconcile the exact hunks against the active file and produce a new review overlay and digest. Do not force application. Document approved differences and keep all untouched production cookie/CAPI files.

```sh
review=/home/southwes/southwest-releases/seo-phase3-review/review
cd "$PRIVATE_VERIFIED_SOURCE"
python3 - "$review/inventory.json" <<'PY'
import hashlib, json, sys
from pathlib import Path
for row in json.load(open(sys.argv[1]))['files']:
    path = Path(row['path'])
    if path.is_symlink() or any(parent.is_symlink() for parent in path.parents):
        raise SystemExit(f'Unsafe source path: {path}')
    actual = hashlib.sha256(path.read_bytes()).hexdigest() if path.exists() else None
    if actual != row['before']:
        raise SystemExit(f'Baseline mismatch, reconcile before applying: {path}')
PY
git apply --check "$review/candidate.patch"
git apply "$review/candidate.patch"
python3 - "$review/inventory.json" <<'PY'
import hashlib, json, sys
from pathlib import Path
for row in json.load(open(sys.argv[1]))['files']:
    path = Path(row['path'])
    if hashlib.sha256(path.read_bytes()).hexdigest() != row['after']:
        raise SystemExit(f'Candidate checksum mismatch: {path}')
PY
git apply --check -R "$review/candidate.patch"
```

### 3. Exact read-only live merge validation

From the private reconciled source root after verifying the archive. This reads only production rules and prints a digest. It does not write the merge. If the live bytes have changed, stop and obtain new approval evidence.

```sh
PYTHONDONTWRITEBYTECODE=1 PYTHONPATH="$PRIVATE_VERIFIED_SOURCE/Frontend/Customer/tools" python3 - "$PRIVATE_VERIFIED_SOURCE" <<'PY'
from hashlib import sha256
from pathlib import Path
from sys import argv
from hosting_config import merge_hosting_config
live = Path('/home/southwes/public_html/.htaccess')
candidate = Path(argv[1]) / 'Frontend/Customer/public/.htaccess'
assert not live.is_symlink() and not candidate.is_symlink()
old, new = live.read_bytes(), candidate.read_bytes()
assert sha256(old).hexdigest() == 'a40b6a2a6c4c40d4309d785c2b57cf32b0ca258782607d4cf6c2f414086c24cd'
assert sha256(new).hexdigest() == '5c823f1d92c1f8839c6ab3229b5102c3ae33564fc81e9abf98b3a53fa98b790e'
print('Merged .htaccess SHA-256:', sha256(merge_hosting_config(old, new)).hexdigest())
PY
```

An earlier successful preflight is useful evidence. Record this exact merge result for the reconciled candidate. If the function rejects the configuration, privately review the actual bytes and update pins only after explicit approval and matching rehearsal.

### 4. Build and isolated rehearsal

- From the reconciled private source, run the lockfile install and existing tests with production Node and Python versions. Retain a verified Git index for the reconciled source because the inventory helper consults its tracked Customer public files. Reproduce the local guarded package using the existing inventory and restore-preview tooling against a disposable document root.
- Ask hosting staff to provision a private network-bound LiteSpeed vhost with matching cPanel PHP handler, rules, redirect behavior and proxy flags. Private network access controls must apply before any content is served. Use synthetic identities, a mock catalogue/Backend, disabled analytics and blocked provider, notification and network egress. Use the [LiteSpeed procedure](SEO_LITESPEED_REHEARSAL.md). A public hostname, authentication prompt on an otherwise public fixture, or changing the production vhost is outside this rehearsal.
- Compare rendered cookie settings, Reject Optional, analytics-only and Advertising choices, withdrawal, renewal, cross-tab behavior and browser/server Purchase deduplication using mocked test events. Keep actual CAPI enabled settings only on live production and preserve them. Keep the source pointer at /home/southwes/southwest-seo-current, active source, both publisher locks, /home/southwes/.public_html-seo-recovery and all workers unchanged.
- A future production payload needs a fresh build in a separate clean private directory from the reconciled source and approved production build settings. Use the trusted production public catalogue API only for read-only generation. Do not use the rehearsal catalogue, fixture preload, test env file or development media host. Run `npm ci`, `npm test`, `npm run build`, and `python3 scripts/shop_crawl.py dist --catalog /path/to/independently-reviewed-public-products.json` from Frontend/Customer. Verify staged parent/variant offers, URLs and prices against independent current data. Reject fixture/localhost hosts in build output, compare complete product memberships and run the guarded inventory against the reviewed baseline. This is an approval gate, not an activation instruction.
- If the account cannot provision a network-isolated matching LiteSpeed vhost, keep the release blocked and request hosting operator assistance. No production changes are needed for that decision.
