# South West Phase 4B Release Acceptance

Date: 2026-12-06

Status: Local implementation acceptance completed.
Production release remains pending.

## Verified results

| Suite | Passed |
|---|---:|
| Backend regression | 144 |
| Additional Merchant regression | 37 |
| MySQL database integration | 2 |
| Customer frontend and HTTP | 237 |
| Deployment recovery | 94 |
| Total | 514 |

Repeated test executions are excluded from the total.

Customer browser tests used the rebuilt production application
with matching API and media configuration.

HTTP acceptance used real Apache and PHP gateways with a
snapshot-derived loopback catalog resolver.

The HTTPS listener simulated trusted proxy metadata.
Live TLS and production API connectivity were not verified
by that fixture.

## Completed implementation

- Centralized authoritative COD pricing.
- Exact variant identity and eligibility validation.
- Signed checkout quotations and price-change confirmation.
- Payment availability parity.
- Production guest-session recovery preservation.
- Variant-specific SEO snapshots.
- Merchant identifier evidence and administrative review.
- Merchant shipping rate fingerprints.
- Shipping and return approval safeguards.
- Merchant synchronization dry-run and retry handling.
- Manual reconciliation without automatic deletion.

## Outstanding release gates

- Disposable MariaDB compatibility tests.
- Authenticated Merchant Admin workflow acceptance.
- Coordinated checkout frontend/backend activation.
- Production backup and rollback readiness.
- Production migration and deployment.
- Live Customer and Admin acceptance.
- Production Merchant dry-run.

## Merchant activation restrictions

MERCHANT_SYNC_ENABLED=false
MERCHANT_SYNC_DRY_RUN=true

Actual Merchant submissions require separate approval.

Shipping coverage, return policies, verified identifiers,
and product crawl eligibility must be approved before
activating submissions.

The existing automatic Google product source must be preserved.

## Scope

South West handles online sales only.

No POS or cashier workflow is included.
