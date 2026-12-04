# Google Crawler Access Incident

## Incident Summary

- Incident ID: SEO-INC-001
- Status: Resolved, monitoring required
- Affected website: https://southwest.lk
- Affected API: https://api.southwest.lk
- Hosting server: node245
- Resolution date: 2026-12-04
- Time zone: Asia/Colombo
- Production application revision: 70f866f

## Symptoms

- Product images failed to render in Google Search Console.
- Google Inspection Tool reported failed image resources.
- Public storefront API requests failed during Google rendering.
- Browser console reported missing CORS response headers.
- Google Merchant Center previously reported 17 products
  with broken image links.
- Normal browser and hosting-terminal requests continued
  to work.

## Timeline

| Date | Observation |
|---|---|
| 2026-11-17 | 129 matched crawler image requests succeeded |
| 2026-11-18 | First observed storefront API 403 responses |
| 2026-11-19 | First observed image 403 responses |
| 2026-11-26 | Significant increase in forbidden responses |
| 2026-11-27 | Persistent failures in filtered crawler logs |
| 2026-12-03 | Phase 3A deployed |
| 2026-12-04 00:04 | Blocking rule removed |
| 2026-12-04 00:10 | Google image rendering confirmed working |
| 2026-12-04 00:11 | Merchant Center issue list observed empty |

Historical counts were based on filtered access logs.
Crawler identities were not independently verified.

## Root Cause

The live API document root contained an IP restriction:

    deny from 66.249.0.0/16

Configuration file:

    /home/southwes/public_html/api/.htaccess

The restriction blocked requests from the specified IP
range, which includes Google crawler infrastructure.

Requests could receive HTTP 403 before reaching the
application's normal API and CORS handling.

The reported CORS errors were consistent with forbidden
responses lacking the expected CORS headers.

The original reason for adding the restriction and the
identity of the person or process that added it remain
unknown.

## Investigation Findings

- Normal API requests returned HTTP 200 and valid JSON.
- Successful API responses contained appropriate CORS headers.
- Tested product images returned HTTP 200 and WebP content.
- CORS preflight requests returned HTTP 204.
- Historical logs contained repeated HTTP 403 responses.
- Old and new sampled product image URLs were unchanged.
- Phase 3A gallery changes affected presentation rather
  than image-loading logic.
- The issue existed before the Phase 3A deployment.
- cPanel IP Blocker did not display the subdomain rule.

## Corrective Action

Removed exactly one matching deny rule from the live
API .htaccess file.

The modification was performed using a Python script
with backup creation, atomic replacement and content
verification.

Other configuration content and file permissions
were preserved.

No frontend, backend or database changes were required.

No firewall or ModSecurity service was disabled.

The restriction was removed for the entire specified
IP range, not exclusively verified Google crawlers.

## Configuration Backup

Private server-side backup:

    /home/southwes/southwest-deployment-backups/GOOGLE-IP-FIX-20261204-000425-665851/api.htaccess.backup

Do not copy the complete hosting configuration into
the application repository.

Do not restore this backup automatically, because doing
so would reintroduce the crawler restriction.

## Verification

- Blocking rule removal: PASS
- Configuration backup verification: PASS
- Remaining configuration preservation: PASS
- Google Search Console image rendering: PASS
- Merchant Center Needs attention list: Empty
- Merchant Center current product list: 26 approved
- Homepage smoke test: 7 of 7 passed
- Remaining storefront smoke tests: Pending
- Full API resource and console recheck: Pending
- Reconciliation of original 17 affected product IDs:
  Pending

At the time of verification, Merchant Center contained
26 automatically discovered products and no manually
submitted products.

The website catalog contained 228 product pages at
Phase 3A deployment.

Approval does not guarantee impressions, rankings,
or sales.

## Preventive Measures

1. Do not introduce broad crawler IP restrictions
   without documenting the security justification.
2. Verify genuine Google crawler identities using
   official Google verification methods.
3. Preserve authentication and rate limiting for
   protected application endpoints.
4. Keep public product images and storefront resources
   accessible to legitimate crawlers.
5. Review subdomain-specific .htaccess files after
   hosting configuration changes.
6. Test Google Search Console rendering after deployments.
7. Monitor Merchant Center product accessibility.
8. Investigate any recurrence before changing CORS,
   image formats or application architecture.
9. Do not trust user-agent strings alone when creating
   security exceptions.
10. Check whether hosting automation recreates the rule.

## Follow-up Actions

- Complete remaining production smoke tests.
- Synchronize the production application revision
  with the main branch.
- Monitor crawler access and Merchant Center status.
- Continue SEO Phase 3B.
- Investigate automated Merchant Center catalog feeds
  in a separate future phase.
