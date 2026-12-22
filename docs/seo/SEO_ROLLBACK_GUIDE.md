> Historical recovery evidence. For current production configuration and acceptance, see the reconciliation reports.

# Customer SEO rollback

Trigger rollback on unexpected public noindex or 404, checkout or login navigation errors, incorrect prices, invalid variants, unsafe redirect behavior, or an unhealthy PHP gateway.

1. Pause the existing SEO schedule and lock out other publishers under the approved Customer and publisher locks. Record incident time, release identity and affected routes.
2. Verify release backup checksums and use `python3 tools/customer_release.py restore-preview "$PRIVATE_RELEASE_JOB" "$PRIVATE_RESTORE_DIRECTORY"` to rehearse the restored files in private storage.
3. Use the reviewed hosting procedure to restore the matching previous Customer HTML, managed product/variant/collection files, sitemap, robots directives and merged Apache rules. Restore the prior router before retiring the gateway and utility file it replaced. Remove candidate-only managed files using the release inventory after the old shell and routing are active. Retain both versions of hashed assets during recovery.
4. For an interrupted existing snapshot refresh, use the documented `bash scripts/refresh-product-seo.sh --recover-only` flow, with the corresponding source revision and recovery directory. The full storefront rollback uses the full Customer release backup.
5. Recheck public routes and sitemap canonicals, combo noindex, utility and payment navigation, manifest integrity and the old source hash. Verify a coordinated dry-run before resuming the approved refresh schedule.

No database, Admin, Meta media, CAPI or PAYable configuration rollback is part of this release. See [existing SEO recovery operations](../../Frontend/Customer/tools/PRODUCT_SEO_OPERATIONS.md).

## Phase 2 update

Scheduled transactions can now back up and restore the marked homepage catalogue changes. The local interrupted publication test restored the prior complete homepage. The full guarded Customer backup and the scheduled publisher recovery remain separate operations. To roll back the Backend featured predicate after a separately authorised activation, restore the prior Backend revision under the normal Backend release procedure, without a migration.
