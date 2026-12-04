# SEO Phase 3C: Product URL Lifecycle Management

## 1. Status

Local implementation and automated verification completed
on December 4, 2026.

Production deployment has not been performed.

Production-equivalent MariaDB compatibility verification
and interactive Admin acceptance testing remain outstanding.

## 2. Objectives

- Preserve permanent public product identities.
- Preserve known historical product URLs.
- Return accurate HTTP lifecycle statuses.
- Prevent obsolete snapshots from overriding current state.
- Preserve historical product and order records.
- Support explicitly approved equivalent replacements.
- Coordinate sitemap and snapshot publication safely.

## 3. Product URL lifecycle

| Product state | HTTP response |
|---|---|
| Active and eligible canonical product | 200 |
| Eligible out-of-stock product | 200 |
| Known historical product URL | 301 |
| Permanently retired with eligible replacement | 301 |
| Permanently retired without replacement | 410 |
| Temporarily inactive or ineligible | 404 |
| Unknown product URL | 404 |
| Restored eligible product | 200 |
| Resolver failure or inconsistent lifecycle state | 503 |

Replacement chains resolve directly to the eligible
terminal product where available.

Historical slugs that were not recorded are not invented.

## 4. Backend implementation

- Immutable public product IDs.
- Historical slug persistence.
- Transactional lifecycle operations.
- Permanent retirement without deleting item history.
- Explicit equivalent replacement support.
- Replacement graph cycle and depth protections.
- Retirement concurrency controls.
- Protected model-level lifecycle operations.
- Authenticated and permission-controlled retirement endpoint.
- Retired product update rejection.

The application-level protections do not guarantee protection
against privileged direct database modifications.

## 5. Database migration

Migration:

Backend/src/migrations/20261204120000-create-product-url-history.js

The migration introduces additive URL history, retirement,
and lifecycle coordination tables.

It validates the required table structures and backfills
existing product identities.

Migration reruns and simulated interrupted migration
recovery were tested.

Automatic destructive down migration is disabled.

An application rollback must preserve lifecycle history.

## 6. Customer implementation

The PHP product gateway resolves authoritative lifecycle state
before serving static product snapshots.

The gateway supports:

- Canonical product responses.
- Historical URL redirects.
- Permanent retirement responses.
- Temporary deactivation responses.
- Resolver outage handling.
- Tracking query preservation.
- Unsafe redirect rejection.
- New eligible products awaiting snapshot generation.

Customer-side navigation also consults lifecycle information
where required.

Existing Shop pagination and filter behaviour are preserved.

## 7. Admin implementation

The product editor supports permanent retirement with:

- Verified saved product identity.
- Product deletion permission checks.
- Optional equivalent replacement public ID.
- Explicit replacement equivalence confirmation.
- Replacement eligibility validation.
- Self-replacement prevention.
- Final irreversible action confirmation.
- Concurrent save and retirement protection.
- Retired product save protection.

The existing Active control remains the mechanism for
temporary deactivation.

The existing specification-loading branch was compared
against Git HEAD and left unchanged.

## 8. SEO publication and recovery

Phase 3C extends publication to include:

- Product snapshots.
- Crawlable Shop listing pages.
- Canonical sitemap XML.
- Reviewed obsolete snapshot retirement.

Publication uses existing publishing locks, private
recovery journals, atomic individual file replacement,
and rollback procedures.

A catalog omission must not be accepted solely because
one API response no longer includes the product.

Removal of previously published catalog paths requires
an independently reviewed catalog inventory.

The inventory must not simply be copied from the
candidate generation being validated.

## 9. Sitemap cron transition

Previous production configuration:

- Standalone sitemap refresh every 15 minutes.
- Product SEO refresh at minutes 5, 20, 35 and 50.

After Phase 3C activation:

- Retain the coordinated product SEO refresh schedule.
- Disable the independent sitemap writer.
- Preserve the previous cron configuration for recovery.
- Publish sitemap changes through the lifecycle-aware
  transaction.

Before activation, suspend both scheduled publishers,
confirm that no previous publication remains running,
check recovery state, and acquire the required locks.

Resume only the lifecycle-aware publisher after successful
activation and verification.

Do not bypass catalog completeness protection to resolve
a scheduled refresh failure.

Legitimate catalog removals require operator review and
a coordinated publication using an independently reviewed
catalog inventory.

## 10. Verification results

| Test group | Passed | Failed |
|---|---:|---:|
| Backend regression | 629 | 0 |
| Customer regression | 193 | 0 |
| Publication and recovery | 90 | 0 |
| Customer hosting configuration | 25 | 0 |
| PHP gateway runtime | 16 | 0 |
| Apache lifecycle integration | 9 | 0 |
| Admin release tooling | 27 | 0 |
| Admin functional checks | 15 | 0 |
| Total recorded passing tests | 1004 | 0 |

Customer regression coverage combines 190 tests from the
browser-enabled run and three separate Apache HTTP tests.

Admin functional checks execute the retirement function
and save guards using simulated API responses.

PHP gateway and Apache lifecycle checks used simulated
resolver responses.

Initial test harness failures were corrected and affected
tests were rerun successfully.

## 11. Build results

Customer strict build:

- 228 static product pages.
- 12 crawlable Shop listing pages.
- 240 sitemap URLs.
- Required product gateway and application shell present.

Admin production build:

- Successful after final retirement save protection patch.

The Customer build used read-only public catalog API data.

## 12. Remaining deployment gates

- Verify compatibility with production MariaDB 11.4.
- Complete interactive Admin acceptance testing.
- Verify actual production PHP and LiteSpeed behaviour.
- Confirm resolver availability and latency.
- Review production cache behaviour.
- Create a fresh verified full application and database backup.
- Prepare coordinated Backend, Admin and Customer releases.
- Suspend lifecycle writes during migration and activation.
- Rehearse rollback and preserve lifecycle history.
- Coordinate the sitemap cron transition.
- Verify production HTTP responses and sitemap consistency.
- Verify the first scheduled lifecycle-aware refresh.

Do not roll back to a lifecycle-unaware storefront after
retirement or rename operations have been accepted without
a separately reviewed compatibility and recovery plan.

## 13. Known limitations

Local database integration used MySQL 9.4 rather than
production MariaDB.

Local HTTP testing used Apache with a test-only CGI bridge
and simulated trusted HTTPS metadata, not production LiteSpeed.

Admin functional testing did not exercise the complete
interface through a browser.

Migration interruption testing did not establish recovery
from every possible forced termination.

Recovery retention and full disaster recovery restoration
remain separate operational concerns.

Search engine indexing improvements have not yet been measured.

No production migrations, deployment, cron changes, or
production lifecycle mutations were performed during the
local verification described here.
