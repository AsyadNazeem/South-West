# Exact Shipping Weight Implementation

Date: 2026-12-06

## Objective

Replace estimated product weight ranges with exact numeric
shipping weights and selectable kg/g measurement units.

## Database

Existing columns are retained:

- shipping_weight: DECIMAL(10,3)
- shipping_weight_unit: kg or g

New migration:

20261206100000-add-shipping-weight-verification.js

Adds shipping_weight_verified with default false.

Existing measurements are not recalculated or erased.

## Admin interface

Numeric weight input and kg/g selection.
Equivalent kilogram preview.
Existing values are retained until explicitly changed.

## Delivery calculations

Weights are normalized to integer milligrams.
Product quantities are included before shipment rounding.
The configured minimum billable weight is one kilogram.
Additional started kilograms use the existing delivery rates.

Existing district, area and prepaid rate configuration is retained.

## Bulk product import

Shipping Weight: column H.
Shipping Weight Unit: column L.

The new template supports kg and g.
Legacy kilogram-only inputs remain unverified.

The existing bulk import remains a product creation workflow,
not an unrestricted existing-product update workflow.

## Merchant integration

Unverified shipping weights prevent Merchant offer submission.
Existing weights remain usable for customer delivery calculations.
Merchant synchronization remains disabled and dry-run only.

## Recorded acceptance

- Core exact weight regression: 59 passed.
- Delivery normalization regression: 42 passed.
- Excel and related regression: 63 passed.
- Disposable MySQL migration: 1 passed.
- Checkout and workbook regression: 81 passed.
- Final Merchant and delivery regression: 37 passed.
- Admin production build: passed.

These suites overlap and must not be added together as
a distinct cumulative test count.

## Outstanding acceptance

- Authenticated Admin browser verification.
- Weight-change checkout quotation reconfirmation.
- Mixed-unit workbook import persistence.
- Production MariaDB compatibility.
- Coordinated deployment and live acceptance.

## Rollback

Back up the database and source before production migration.

Application rollback should retain the additive verification
column where possible.

Reversing the migration removes verification metadata but
preserves numeric shipping measurements and units.

Historical order delivery charges must remain unchanged.

## Deployment status

Not deployed to production.


## Latest acceptance results

- Actual delivery pricing and Merchant tests: 37 passed.
- Complete workbook and legacy recovery regression: 73 passed.
- Customer regression: 222 passed, 15 skipped, zero failed.
- Modified Customer Vue components: compiled successfully.

Legacy workbook repair retains the original kilogram-only
format without marking estimated weights as verified.

These suites overlap with previous executions.
The skipped Customer tests remain outstanding for this release.
