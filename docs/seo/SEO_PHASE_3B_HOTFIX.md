# Phase 3B Production Hotfix

Date: 2026-12-04
Baseline release: b14d143

## Incident

Following Phase 3B deployment, several homepage brand
logos failed to display.

Seven original image URLs returned HTTP 404 when
requested through southwest.lk and HTTP 200 when
requested through api.southwest.lk.

The shared media URL utility derived the upload
origin from VITE_API_URL. The production build used
https://southwest.lk/api, causing relative upload
paths to resolve against the storefront domain.

Absolute responsive image request failures were
also observed. Their cause has not been confirmed.

## Media URL correction

Introduce VITE_MEDIA_URL as an independent media
origin configuration.

When VITE_MEDIA_URL is absent or blank, retain the
existing VITE_API_URL origin fallback.

Absolute image URLs remain unchanged.

## Production build configuration

    SW_SEO_STRICT_REFRESH=1 \
    VITE_API_URL=https://southwest.lk/api \
    VITE_MEDIA_URL=https://api.southwest.lk \
    npm run build

Both production URL variables must be supplied
when building the Customer frontend.

## Hosting configuration correction

Preserve the exact reviewed cPanel error document
block alongside the existing PHP handler.

    <Files 403.shtml>
    order allow,deny
    allow from all
    </Files>

Reject modified or duplicated error document blocks.

This correction synchronizes the previously tested
production release preparation adjustment with Git.

## Regression verification

- Media URL tests: 15 passed.
- Hosting and permission tests: 25 passed.
- Git diff validation: passed.

## Deployment scope

Customer frontend only.

No Backend deployment, database migration,
Admin deployment or dependency changes required.

Preserve existing production hosting configuration,
API configuration, uploads and retained assets.

Use guarded publication and immediate file rollback
copies.

## Outstanding verification

- Strict production build.
- Complete catalog crawl audit.
- Generated snapshot image URL verification.
- Homepage and Brands directory image loading.
- Desktop and mobile browser verification.
- Scheduled SEO refresh compatibility.
- Investigation of any remaining responsive
  image request failures.
