# SEO Phase 4A: Category and Brand Landing Pages

## Release status

- Date: 2026-12-04
- Phase 3C baseline: 0e6061e1e0300de3b556c7b45a8071499fbf115d
- Verified CI candidate: 4947f34bb19c50c09775a1933c1949240a640531
- Development verification: passed
- Production deployment: pending

## Scope

Phase 4A extends the existing product SEO architecture with
crawlable category and brand landing pages, permanent URL
identities, collection-specific filters and storefront improvements.

The system remains an online-only storefront.

## Permanent landing identities

Migration:
20261204180000-create-store-landing-urls.js

The store_landing_urls registry reserves immutable slugs using
category or brand identity. Slug uniqueness is enforced within
each namespace.

Existing entities receive reserved slugs during migration.
Renaming an entity does not change its reserved URL.
Reservations survive entity deletion and are not reassigned.

The migration validates the registry schema, InnoDB storage,
primary key, unique index and completeness of the backfill.

Application rollback must retain the registry.

## Public routes

- /category/{slug}
- /category/{slug}/page/{page}
- /brand/{slug}
- /brand/{slug}/page/{page}

Populated canonical landing pages are indexable.
Empty collections remain accessible but are not indexable.
Filtered and sorted variations are not indexable.
Supported campaign tracking parameters preserve clean canonical
indexability.

Unknown or unavailable landing identities return HTTP 404.
Temporary authority failures return HTTP 503.
Canonical aliases redirect with HTTP 301.

The PHP gateway checks current API authority before serving
a matching snapshot or generating fallback content.

## Static SEO and publication

The coordinated publisher manages product snapshots, numbered
Shop pages, taxonomy directories, landing snapshots and sitemap
updates.

Landing pages contain real product links and collection metadata.
Category parents include products from visible descendants.

Populated first-page landing URLs are included in the sitemap.
Additional numbered landing pages are discoverable through
crawlable pagination links.

The existing publication locks and transaction recovery safeguards
remain in use.

Unexpected product omissions, landing identity losses, obsolete
landing pages or collection membership losses require review.

Intentional reductions must use the independently verified
inventory arguments when required:

- --reviewed-catalog /absolute/path/catalog.json
- --reviewed-landings /absolute/path/landings.json

The reviewed landing inventory contains entity identity triples
and complete collection membership.

Do not bypass inventory validation or manually delete incomplete
recovery transactions.

## Storefront functionality

- Canonical category and brand navigation.
- Category header strip on both landing page types.
- Collection-specific brands, categories, warranties and colours.
- Actual collection-wide minimum and maximum discounted prices.
- Server-side filtering and sorting.
- Apply Filters and Clear all controls.
- Responsive filter panel and grid/list views.
- Up to five columns on category and brand pages.
- Up to six columns on Shop and homepage Just For You.
- Styled pagination and Load More controls.
- Search ranking prioritizes relevant product categories.
- Stable ordering outside homepage shuffled listings.

Facet options are scoped to the selected collection, rather than
recalculated after every individual filter selection.

## Admin retirement interface

The Admin product editor provides clearer permanent retirement
warnings, compact confirmation controls and replacement product
search instead of requiring administrators to enter UUIDs.

Existing retirement permissions, replacement eligibility checks
and explicit confirmation safeguards remain in place.

## Final verification

Local automated regression:
- Backend: 632 passed
- Customer: 196 passed
- Publication and recovery: 92 passed
- Hosting configuration: 25 passed
- Admin release utilities: 27 passed
- Total: 972 passed

Both Customer and Admin builds passed.
Actual Apache and PHP fallback verification passed.

MariaDB 11.4.13 compatibility:
- 27 passed
- 0 failed
- 0 skipped
- GitHub Actions run: 47357167699
- https://github.com/AsyadNazeem/South-West/actions/runs/47357167699

Combined recorded automated checks: 999.
The MySQL and MariaDB suites contain overlapping coverage.

Operator-reported manual browser acceptance: 11/11 passed.

## Local database verification

- MySQL 9.4.0
- Existing category records: 106
- Existing brand records: 73
- Existing product records: 224
- Landing identities created: 179
- Missing identities: 0
- Existing catalog counts preserved

A checksummed local database backup was created before migration.
Full backup restoration was not rehearsed.

## Fixture build results

- Static product snapshots: 228
- Numbered Shop pages: 12
- Landing snapshots: 98
- Managed taxonomy files: 101
- Additional indexable landing URLs: 92
- Sitemap URLs: 332
- Product discovery coverage: 100 percent
- Maximum product crawl depth: 3

These counts describe saved test fixtures, not production inventory.

## Production deployment requirements

1. Verify the exact approved release commit.
2. Take and verify a fresh production backup.
3. Verify available storage and database compatibility.
4. Verify cursor signing configuration without exposing secrets.
5. Suspend scheduled SEO publication and drain active publishers.
6. Pause administrative catalog edits during activation.
7. Apply and verify the additive landing identity migration.
8. Activate and verify the Backend.
9. Build Customer using the migrated production catalog.
10. Prepare and rehearse guarded frontend activation.
11. Deploy Customer and Admin with verified rollback inventories.
12. Verify public routes, filters, sitemap, images and HTTP statuses.
13. Complete a coordinated dry-run and publication.
14. Resume only the coordinated SEO cron and verify its execution.

The standalone sitemap publisher must remain disabled.

## Rollback and limitations

Application rollback must retain the additive URL registry and
existing order and product history.

Use reviewed release backups and the existing deployment locks.
Do not restore an entire historical database over new orders.

Production HTTP behaviour, live inventory counts, scheduled
publication and actual hosting performance remain to be verified.

Passing local tests does not guarantee search-engine indexing,
Merchant Center approval, ranking improvements or increased sales.

Phase 4A is not operationally complete until production deployment
and scheduled publication verification have passed.
