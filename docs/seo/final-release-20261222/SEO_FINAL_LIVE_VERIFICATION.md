# Controlled live verification

Record baseline status, headers, canonical, raw redirect Location, and representative response times before activation. Operator and rollback owner must remain available during the window. Use synthetic route parameters, no real order/payment, and no tracking test events. Use raw GETs to read bytes; do not follow payment redirects against real callback data.

| Check immediately after activation | Roll back immediately if |
|---|---|
| Apex/HTTPS/www redirects and protected host behavior | Redirect loop, wrong host/scheme, loss of a fresh expected page, or repeated unexpected 5xx |
| Homepage, Shop/page 2, category, brand, product, variant and Offers initial HTML | Missing important route, wrong canonical/robots, widespread missing assets, stale or materially wrong price/availability |
| Missing product, missing combo, combo listing and valid detail | Missing route gives false 200, valid combo missing, combo policy changes from noindex, follow |
| Cart, login, checkout, order shell and payment-result, with and without trailing slash and an encoded synthetic query | Broken utility routes, leaked data, changed query bytes or authentication/payment handling, missing noindex |
| Protected inventory, media/feed paths, analytics consent and iframe CSP | Any exposure, protected file change attributable to this release, consent or CSP regression |
| Backend/Admin health, existing worker output and approved source pointer | Backend health/error regression, displaced pointer or a scheduled SEO failure attributable to the release |

~~~sh
base=https://southwest.lk
for route in / /shop /shop/page/2 /offers '/offers?brand=1' /combo-offers /combo-offers/no-such-combo-qa /cart /login /sitemap.xml /robots.txt /landing-inventory.json; do
  curl -sS --max-time 12 -D - -o /dev/null "$base$route"
done
curl -sS --max-time 12 -D - -o /dev/null 'https://southwest.lk/payment-result/?ref=qa%2Fopaque%2Bvalue&status=fixture'
curl -sS --max-time 12 -D - -o /dev/null 'https://www.southwest.lk/payment-result/?ref=qa%2Fopaque%2Bvalue&status=fixture'
~~~

Fetch initial bodies for title, H1, robots, canonical, Offer and internal links; compare response and HTML directives for combo and utility routes. Check a responsive browser session with clean consent state. Verify two SEO publication cycles where operationally possible. A legitimate existing catalogue refresh may change its CSV digest. See the [immediate rollback commands](SEO_FINAL_ROLLBACK_RUNBOOK.md).
