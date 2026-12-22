# Approved variant slug migration

## Root cause and scope

Publication formerly treated every disappeared variant filesystem path as a removal. Here product 199 retains UUID b3bb57e9-3193-4fd0-98f0-a54f727067c7 and variant 239. Only the parent slug changed from model-bdh-1 to model-bd-1. Product 312 and variant 417 are independent additions. The operator observed one removed path and two additions, with no lost stable identities. The old public product URL returned 301 and the replacement returned 200.

Both publishers now reconcile the stable UUID and variant ID, verify the old and new embedded parent identity, numeric product ID, active variant, canonical, robots and selected Offer URL, and require the reviewed canonical catalogue and exact move list. Candidate snapshot consistency still uses the full existing validation. Ambiguous identities, unapproved moves and actual variant deletions fail closed. The optional previously supported scheduled full-path variant inventory remains an additional check. It cannot authorize deletion or replace a move approval. A completed move makes its approval stale. Routine scheduled jobs should omit the one-time option.

## Exact approval file

Create this JSON in private staging only after independent API reconciliation, review of the old and new canonical, and operator signoff. Paths are relative to the Customer document root. UUID and variant ID are strings. Add one entry for each exact move. Omit the optional flag altogether when there are no moves.

~~~json
{
  "version": 1,
  "migrations": [
    {
      "from": "product-variants/adjustable-gas-spring-monitor-desk-single-arm-model-bdh-1-b3bb57e9-3193-4fd0-98f0-a54f727067c7/239.html",
      "to": "product-variants/adjustable-gas-spring-monitor-desk-single-arm-model-bd-1-b3bb57e9-3193-4fd0-98f0-a54f727067c7/239.html",
      "product_uuid": "b3bb57e9-3193-4fd0-98f0-a54f727067c7",
      "variant_id": "239"
    }
  ]
}
~~~

Do not list product 312 or variant 417 as a migration. Use the approved catalogue and landing files with both commands from the corrected private Customer source:

~~~sh
python3 tools/customer_release.py inventory "$DIST" "$LIVE" --reviewed-catalog "$REVIEWED_CATALOG" --reviewed-landings "$REVIEWED_LANDINGS" --reviewed-variant-migrations "$REVIEWED_VARIANT_MIGRATIONS"
python3 tools/customer_release.py prepare "$DIST" "$LIVE" "$JOB/transaction" --reviewed-catalog "$REVIEWED_CATALOG" --reviewed-landings "$REVIEWED_LANDINGS" --reviewed-variant-migrations "$REVIEWED_VARIANT_MIGRATIONS"
~~~

The manifest records the retirement, validated old bytes and replacement. Both Customer and scheduled publication install replacements before retiring obsolete paths. The Customer deployment holds both existing locks; direct scheduled publication holds the publisher lock and its shell wrapper holds the refresh lock first. The normal recovery path keeps both before/after checks and recovers transaction state without manual deletion. For a separately authorized future scheduled migration, use the existing wrapper with the same absolute reviewed files and `--reviewed-variant-migrations` for both dry run and publication. Do not add it to cron.

## Reusing the existing cPanel build

This correction changes validators and deployment tools only. It does not change generation inputs, the public gateway, application bundles or .htaccess. The existing production dist can be reused if it came from the recorded approved build of f0f3863 with deployed Customer settings, has remained in private custody and matches its recorded build inventory or checksums. Review Git changes from that build SHA to the corrected SHA and require generation inputs, public assets and lockfiles to be identical. With the corrected private checkout, point DIST to the existing absolute private dist, run Shop crawl, gateway lint and full inventory/prepare, and confirm the operator-reported 307/413/448 counts, exact variant move, catalogue/landing inputs and current API freshness. Create a new transaction and seal. Never reuse the earlier failed transaction or its before images. If provenance, freshness or bytes cannot be verified, build again from the corrected checkout into fresh output.

The SEO-only generator deliberately calls mkdir on a new product-variants directory. EEXIST means the supplied destination was already populated. The scheduled wrapper creates a new staging root every run, and the normal deployment build starts with fresh Vite output. Preserve the guard. Do not regenerate in an existing dist or delete live variant files to work around it.

## Local evidence and remaining gate

The reported old and new paths were exercised locally with a disposable catalogue tree. Full selective prepare, activation, retirement and rollback restored the 0644 old bytes, protected the feed fixture and removed the replacement. The scheduled publisher also installed the replacement and retired the old variant under its journal. Local fixtures include approval refusal, additional and multiple migrations, masked/invalid identities, unsafe files, lock contention and interrupted activation recovery.

Current production bytes and catalogue freshness must still be checked under the existing controlled-live procedure. No production hosting path, database, service or cron was changed.
