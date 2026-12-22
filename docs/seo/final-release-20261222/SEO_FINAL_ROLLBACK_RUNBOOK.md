# Immediate selective rollback

Keep this shell and the verified job available during the activation window. Use the exact variables/functions from the [deployment runbook](SEO_FINAL_DEPLOYMENT_RUNBOOK.md). If using a new shell, source no unknown code; reconstruct those values from the pinned private job and confirm the existing lock paths. Keep controlled smoke testing stopped during rollback.

~~~sh
SEAL=$(cat "$JOB/customer-seal")
PREVIOUS=$(cat "$JOB/previous-source")
python3 "$SOURCE/tools/customer_live_transaction.py" rollback "$JOB/transaction" \
  --live "$LIVE" --seal "$SEAL" --pointer "$POINTER" --previous "$PREVIOUS" --candidate "$SOURCE"
test "$(readlink "$POINTER")" = "$PREVIOUS"
cmp "$LIVE/.htaccess" "$JOB/transaction/backup/.htaccess"
~~~

The helper recovers an interrupted mixture only when every path is the exact before- or after-image. It restores routing first, restores the prior SEO source pointer, and removes newly introduced files only if their verified candidate bytes are still present. If any file differs, the helper stops before mutation. Do not force it. Resolve unknown bytes or lock ownership with the operator, using the fresh backups and approved recovery procedure.

If the release replaced the Backend combo service, roll that back separately after Customer routing, including after a failed Backend-only activation. Stop on unknown bytes.

~~~sh
check_sha "$BEFORE_COMBO" "$JOB/comboOfferCatalogue.before.js"
replace_combo "$JOB/comboOfferCatalogue.before.js" "$AFTER_COMBO" "$LIVE_COMBO" "$BEFORE_COMBO"
"$BACKEND_RELOAD"
check_sha "$BEFORE_COMBO" "$LIVE_COMBO"
~~~

Check prior HTTPS and www behaviour, the original Shop and product, missing product status, utility and encoded payment routes, API, catalogue health and the next scheduled SEO refresh. Preserve all backups and evidence. Do not restore the entire web root or database for this source-only release.

The operator verified the current backup set. Restore the exact transaction before-image. When prepared against the reviewed live file, the restored .htaccess digest is `d35464edd11185505faa0e0ae403e4defe318648f0020e7b7ba1673d0cd4728d`. Keep the captured production file and fixture separate.

For this release, review the sealed `variant_migrations` and `retire_variant_snapshots` entries and the private old variant file before activation. The replacement installs before the old variant retires. Rollback restores the old snapshot at its original path with its recorded bytes and 0644 mode and removes only an exact matching newly installed replacement. After rollback, compare the old file to the restore preview and verify the source pointer and original hosting bytes. Do not manually rename or copy variant files in the live tree. If interrupted, rerun the existing guarded rollback command; unknown live bytes stop recovery.
