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
