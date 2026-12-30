# Product SEO Publication and Recovery

## Purpose

The Customer storefront generates static product snapshots
containing crawlable product information, images, prices,
availability and approved structured specifications.

SEO publication is separate from full Customer deployment.

## Publication safeguards

- Strict variant API retrieval during scheduled refresh.
- Retry protection for transient variant API failures.
- Product HTML and structured offer validation.
- Sitemap membership and asset compatibility validation.
- Frontend shell compatibility checks.
- Private transaction manifests and original file backups.
- Atomic individual product file replacement.
- Automatic rollback after recoverable publication failures.
- Explicit recovery after interrupted publication.

Individual file replacement is atomic. The entire catalog
publication is not a single atomic filesystem operation.

## Execution modes

The refresh script supports:

- `--dry-run`: Generate and validate without publication.
- `--publish`: Validate and publish product snapshots.
- `--recover-only`: Resolve incomplete transactions.

Dry-run is the default execution mode.

Production publication requires separate operator approval.

## Recovery storage

The default recovery directory is a private sibling of
the live website directory.

For a live directory of `$HOME/public_html`, the default is:

    $HOME/.public_html-seo-recovery

The recovery directory must remain outside the public
document root and must be owned by the deployment user.

Recovery directories must not be exposed through HTTP.

Transaction directories contain manifests and backups
of replaced product snapshots.

## Transaction states

| State | Operational meaning |
|---|---|
| preparing | Backup preparation has started |
| prepared | Backups ready; publication not started |
| publishing | Product replacement may be incomplete |
| rolling_back | Recovery may be incomplete |
| committed | Publication completed |
| rolled_back | Original snapshots restored |
| abandoned | Preparation ended without publication |

Incomplete transactions block further publication and
guarded Customer activation.

Preparing and prepared transactions can be abandoned
without restoring website files.

Publishing and rolling_back transactions require
validated recovery.

## Frontend identity

Publication records the SHA256 checksum of app-shell.html
before product replacement begins.

Explicit recovery rejects interrupted publication when
the frontend identity is missing, invalid or different.

Do not edit the recorded checksum to bypass recovery
protection.

The shell checksum is not a complete fingerprint of
every deployed asset or website file.

## Recovery procedure

1. Stop conflicting Customer deployment activity.
2. Review the publication failure and transaction manifest.
3. Confirm that the correct source revision is available.
4. Confirm the live root and configured lock paths.
5. Confirm that the frontend identity has not changed.
6. Use the approved refresh script recovery mode.
7. Verify the resulting transaction state.
8. Run a new dry-run before another publication.
9. Investigate any unresolved recovery failure manually.

Do not manually delete incomplete transaction directories.

Do not restore snapshots from a different frontend release.

## Deployment coordination

The SEO refresh wrapper acquires the refresh lock first.

The Python publisher acquires the publisher lock.

Customer activation must acquire both locks in this order:

1. Refresh lock.
2. Publisher lock.

The guarded activation entry point implements this order
and rejects incomplete SEO transactions.

The activation command must execute synchronously and
complete any necessary rollback before exiting.

Inherited lock descriptors protect the activation child
if its wrapper is terminated.

Commands must not close inherited lock descriptors or
launch detached activation processes.

The guarded entry point does not implement deployment
or deployment rollback itself.

The actual hosting activation command must be reviewed
and tested before production use.

Never delete active lock files to resolve contention.

## Configuration

Relevant environment variables:

- SW_SEO_NODE
- SW_SEO_LIVE
- SW_SEO_API
- SW_SEO_LOCK
- SW_SEO_RECOVERY_ROOT
- SW_SEO_PUBLISHER_LOCK

The refresh wrapper and guarded activation procedure
must use the same live root and lock configuration.

Direct publisher execution must use the same publisher
lock and recovery directory as the refresh wrapper.

## Initial backup retention policy

Automatic deletion is disabled for the initial release.

Retain all transaction manifests and recovery backups
until production storage usage and recovery behaviour
have been reviewed.

Never automatically remove:

- Preparing transactions.
- Prepared transactions.
- Publishing transactions.
- Rolling-back transactions.
- Invalid or unreadable manifests.
- Interrupted initialization directories.

Completed transactions may be considered for future
retention cleanup only after explicit operator approval.

No automatic cleanup command is authorized by this
document.

## Storage monitoring

Review available filesystem capacity before publication.

Monitor the recovery directory size and transaction count.

If storage usage becomes excessive, suspend further
publication and review a retention policy.

Do not delete recovery data merely to allow a failed
publication to continue.

## Local regression tests

Run from Frontend/Customer:

    python3 -B tests/product_seo_recovery_test.py
    python3 -B tests/customer_deployment_guard_test.py
    python3 -B tests/product_seo_frontend_identity_test.py

These tests use temporary simulated website directories.

## Production readiness requirements

Before activation:

- Complete final isolated publication verification.
- Verify actual hosting lock and filesystem compatibility.
- Review scheduled refresh configuration.
- Verify public directory and file permissions.
- Verify static product serving and canonical responses.
- Review the exact Git change set.
- Preserve unrelated working-tree changes.
- Obtain explicit deployment approval.

After activation:

- Verify public product URLs and HTTP status codes.
- Verify product content without JavaScript.
- Verify JavaScript-enabled storefront functionality.
- Verify canonical URLs and structured product offers.
- Verify image delivery and sitemap accessibility.
- Monitor Google Search Console and Merchant Center.

## Scope limitations

Product retirement and automated sitemap synchronization
are separate follow-up work.

This procedure does not guarantee Google indexing,
Merchant Center approval or increased sales.

Customer deployment and SEO refresh must not be treated
as interchangeable operations.

## Phase 3B Shop pages

The Phase 3B shell declares the Shop layout version. Its refresh requires a complete, ordered Shop crawl and the same frontend asset references as that shell. The publisher can update the root Shop landing and numbered Shop HTML files. It backs up obsolete numbered listings before retiring them. Keep the matching publisher, recovery code and Shop crawl module together, including during recovery. The filtered shells and homepage belong to the full Customer deployment.

Run `python3 scripts/shop_crawl.py dist` on a full candidate build. Add `--catalog paths.json` to compare against an independent JSON array of public product paths. The crawler starts at the homepage and follows anchors. The publisher starts at Shop because scheduled refresh stages contain a copy of the application shell in place of the actual homepage. See the [Phase 3B implementation and deployment report](../../../docs/seo/SEO_PHASE_3B_IMPLEMENTATION.md).

A Phase 3B refresh compares the proposed catalog with product links already published in the live sitemap and Shop pages. An omission stops the refresh before any replacement or retirement. For an intentional removal or slug change, independently verify the entire eligible catalog and export its canonical product paths as a JSON array. Pass its absolute path to the existing wrapper as `--dry-run --reviewed-catalog /absolute/path/catalog.json`, then use the same file with the approved publication. The wrapper retains both existing locks. The private release inventory and preparation commands also accept `--reviewed-catalog`. Use a fresh export for each intentional removal. The refresh leaves sitemap publication to the existing release process, so reconcile the sitemap as part of an approved catalog reduction.

See the [Phase 3B hardening report](../../../docs/seo/SEO_PHASE_3B_HARDENING.md) for verified crawl depth, tracking behaviour and release prerequisites.

## Explicit variant snapshot publication (Phase 4B.3)

Variant snapshots are internal files at
`product-variants/<canonical-product-slug-and-UUID>/<positive-variant-id>.html`.
They are not sitemap entries or public direct-file URLs. The product gateway
serves the exact snapshot for a valid explicit `?variant=ID` request. The
reviewed rewrite rules deny direct requests for the internal directory.

Generation is opt-in (`SW_SEO_VARIANT_SNAPSHOTS=1`). A full release must
install the reviewed rewrite configuration and variant-aware gateway before
any variant files are exposed. Review the full release payload and backup,
including `previous_variant_snapshots` and `new_variant_snapshots`. The
full-release preparation tool does not activate or remove files. Its variant
removal guard remains in force; use the separately reviewed refresh process
for retirement. Do not use the old activation script unchanged: the operator
must include nested variant files, permissions and rollback in the activation
rehearsal.

After the full release has been verified, run a strict variant refresh with
`SW_SEO_VARIANT_SNAPSHOTS=1` and `--dry-run` first. The shell wrapper passes
`--variant-snapshots` to the Python validator. The validator requires the
reviewed live PHP gateway and merged cPanel rewrite configuration. It rejects
a disabled variant refresh when live variant files exist, and rejects a
missing staged variant directory when enabled. Do not schedule an old
non-variant refresh against a variant-enabled live site.

Variant snapshot inventory must match the active variants embedded in each
staged parent file. The validator checks parent canonical URL, noindex/nofollow,
exact variant SKU, schema, visible price/availability/specifications, and
compatible frontend assets. For a retirement, supply `--reviewed-variants`
with an absolute path to a private JSON array of the complete independently
reviewed candidate relative variant filenames (not just removed files).
Do not approve a catalog by copying the generated inventory without checking
it against authoritative catalog data. Existing reviewed parent and landing
inventory requirements remain unchanged. The Python validator reports the
proposed variant inventory before review validation; the generator's private
stage may also be inspected separately for review. A failed validation does
not write live files.

Publication uses the same manifest for parent, listing, landing, sitemap and
variant operations. Nested public directories use 0755; variant HTML uses
0644. Backups remain private. The publisher verifies the complete variant file
membership and byte contents before commit. After failure, recover through
`--recover-only` using the existing lock and frontend identity safeguards.
Empty variant directories may remain after rollback or retirement; they do
not contain public offers. Never recursively delete the managed tree as a
substitute for recovery.

A completed refresh is not a continuous stock or price synchronization
mechanism. Snapshot freshness between refreshes and the behavior during
multi-file activation must be verified separately before Merchant submission.
