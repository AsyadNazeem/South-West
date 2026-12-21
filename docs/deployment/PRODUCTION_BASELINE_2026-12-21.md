# South West Production Baseline

Date: 2026-12-21

## Purpose

Record verified production differences before further
SEO and Meta catalogue development.

This document is a reference, not a deployment instruction.

## Customer hosting

- Production uses LiteSpeed and cPanel PHP 8.4.
- Preserve cPanel-generated PHP handlers during publication.
- Preserve existing custom 403 page access configuration.
- Payment-result routes accept an optional trailing slash.
- Combo offer routes accept an optional trailing slash.
- Production combo detail routing accepts any single path segment.
- Combo offer routes use X-Robots-Tag: noindex, follow.
- Guest order tracking routes are supported.
- Existing Meta measurement CSP must remain protected.

Production .htaccess SHA-256:

a40b6a2a6c4c40d4309d785c2b57cf32b0ca258782607d4cf6c2f414086c24cd

The portable Git .htaccess is retained pending controlled
SEO routing reconciliation and LiteSpeed regression testing.

## Meta catalogue

All 14 catalogue implementation files checked during
reconciliation matched the deployed Backend source.

The existing catalogue implementation history is preserved.

The media subdomain experiment has not resolved the
intermittent Meta feed and image retrieval failures.

## Static media subdomain

Host: media.southwest.lk

- Directory indexing disabled.
- MultiViews disabled.
- Rewrite engine disabled.
- Default 404 response.
- JPEG, PNG, WebP and CSV MIME types configured.
- Images use public caching with max-age=86400.
- CSV files use no-cache, must-revalidate.

The media directory must be excluded from Customer
publication and rollback operations.

Generated CSV and image files are not committed.

## CAPI

- Production uses restricted external ID and user-agent matching.
- Purchase event IDs use deterministic HMAC-SHA256.
- Duplicate handling preserves existing eligible event IDs.
- The event ID secret must remain stable and private.
- Production credentials must never enter Git.
- No synthetic Purchase events should be sent to production.

## Scheduled workers

Existing scheduled jobs cover:

- Product SEO refresh.
- Paid invoice processing.
- PAYable payment status reconciliation.
- Admin order email notifications.
- Meta catalogue image preparation.
- Meta Purchase outbox processing.

No scheduled jobs were modified during reconciliation.

## Deliberately excluded differences

- Generated sitemap and HTML snapshots.
- Production environment files and credentials.
- Historical maintenance-specific migration scripts.
- Production-missing development scripts and tests.
- Generated catalogue CSV files and product images.
- Logs, database backups and installed dependencies.

## Outstanding validation

- Local regression testing of the combined release.
- CAPI configuration and automated test reconciliation.
- Production-compatible LiteSpeed SEO rehearsal.
- Meta catalogue upload and image retrieval reliability.
- Complete source coverage beyond the files audited.
