# South West Meta Pixel release

Deploy the Customer build and the Backend checkout quote update together. The Backend adds the existing public combo reference to each quoted bundle. There are no database migrations. Deploy the Customer build's static files and Apache rules together so direct combo links and private-document transitions resolve correctly.

Add these variables to the existing production Customer build environment and preserve the other release variables.

```dotenv
VITE_META_PIXEL_ID=28480896388253316
VITE_META_PIXEL_ENABLED=true
```

Browser activation requires Vite production mode and the exact origin `https://southwest.lk`. Keep the flags unset in development, staging and preview builds. The production API remains `https://api.southwest.lk/api`.

## Consent and data

The updated Cookie settings prompt collects separate analytics and advertising choices. It asks again on upgrade because the legacy analytics key could be written by automatic launch-time acceptance. Essential checkout, account and preference storage remain available. Revocation stops subsequent application tracking, removes the Meta frame and updates Google's consent. Google's advertising signals stay denied. Storage events synchronize effective consent across tabs.

GTM retains container `GTM-WVVWN69R` and the existing GA4 event names and campaign mapping. Campaign storage begins after analytics consent and is cleared on revocation. Sensitive URLs use separate documents when GTM has started. Google collection is suppressed for the lifetime of a document entered through a private URL, which also reduces Google funnel coverage on tokenized checkout and payment URLs. The existing GA purchase path remains COD-only where Google can run.

The sandboxed measurement document has an opaque origin and no referrer. Meta receives the fixed measurement URL and a separate `page_path` parameter on public PageView events. Dynamic product, combo and collection pages report route templates so that an unverified URL segment cannot enter the event. Verify that Events Manager accepts this event source before enabling campaigns. The sandbox blocks ordinary first-party cookie and storage access and omits the landing referrer and click ID. Domain verification and first-party ad attribution are distinct checks. A verified domain alone does not establish attribution, and the isolated SDK has no documented compatibility guarantee for Pixel Helper or Test Events. Reports and URL-based rules that depend on Meta's automatic page URL will see the measurement URL. Use the explicit page path where the reporting interface supports custom parameters. Search events contain the action only. Free text stays out of the event, even when it resembles a product query. Automatic event collection is disabled in the SDK configuration. No customer identity is mapped for advanced matching.

Product variants use `sw-v-<variant ID>`, matching the Merchant feed. Products without a known variant use their public product UUID where available. Each combo is one `combo-<public SKU>` item at its configured price. Meta catalogue audiences require a corresponding catalogue entry using that exact ID. A mixed basket contains standalone items and bundles. Bundle components do not contribute separate revenue.

View, wishlist and cart values use the displayed or configured unit price and recorded quantity. InitiateCheckout uses the discounted quote subtotal before shipping and tax. AddPaymentInfo uses the complete quote total. Purchase uses the backend COD order total or verified PAYable receipt amount, inclusive of discounts, shipping and any tax already included in the backend total. Line prices reflect applicable item discounts. Order-level promotions can make the order total differ from the sum of line prices.

New PAYable checkouts retain a validated basket snapshot for up to 24 hours of purchase eligibility under the same advertising consent grant. Authorized status reads supply the settled amount. Pending, failed, cancelled and refunded statuses are ineligible. Historical order views cannot independently create a purchase intent. COD uses the new order response. Existing Google deduplication markers retain their meaning. Meta uses separate browser reservations, queue markers and a random opaque event ID per queued Purchase. Browser storage suppresses repeat calls in the same browser on a best-effort basis, including simultaneous polling. Queue acceptance is distinct from Meta delivery.

Browser-only measurement can miss events when storage is unavailable, browsers or extensions block the SDK, customers close the browser before settlement, the consent grant changes, or payment completes on another device. Browser markers cannot guarantee cross-device or exactly-once delivery. A future authenticated server integration can reuse the event schema and catalogue mapping. Coordinate a shared opaque event ID between browser and server before deploying Conversions API deduplication.

## Release verification

1. Inspect and preview the published GTM container. Search tags, templates and custom HTML for `28480896388253316`, `fbq`, `fbevents.js` and Meta integrations. Resolve any duplicate Pixel or automatic tag. Check GA4's automatic page-view settings against the explicit `page_view` event and review Google ad consent signals.
2. Open a fresh browser profile with Meta Pixel Helper. In DevTools Network enable Preserve log. Open the production storefront and filter for `meta-measurement`, `fbevents.js`, `facebook.com/tr` and `gtm.js`. Confirm rejection leaves optional requests absent. Test analytics-only, advertising-only and both choices in separate fresh sessions. Reopen Cookie settings and revoke advertising. Confirm the frame disappears and subsequent navigation produces no further Pixel events. Repeat the revocation with another storefront tab open.
3. In Meta Events Manager select data source `28480896388253316`, open **Test Events** and use **Test browser events** to open `https://southwest.lk`. Confirm the Pixel ID and events in Pixel Helper and Test Events. Use Network and the iframe context to inspect requests when Pixel Helper's top-frame summary does not show them. Inspect the automatic document URL and referrer fields for the fixed measurement URL and absence of private route or query data. Check event acceptance and diagnostics before relying on this integration for campaign reporting.
4. Navigate between Home, Shop, a paginated listing, Offers, Combo Offers, public product and combo details, category and brand landings, and a policy page. Check for one **PageView** per public destination and a corresponding `page_path`. Changing only a variant or listing filter should not produce another PageView. Private account, authentication, order and payment-result routes should produce no PageView.
5. Load a product, choose a variant, then open a combo. Check **ViewContent** for the displayed price and correct variant or bundle ID. Run a real product and combo search and check **Search** only after results load. Verify the event contains no search string.
6. Add a product and a configured bundle in guest and authenticated carts. Check **AddToCart** after success. Edit a combo already in the cart and confirm there is no additional AddToCart. Verify **AddToWishlist** for a new addition and none for removal. Verify **CompleteRegistration** only for an approved new registration, with no contact or identity fields.
7. Enter checkout with products, bundles and a mixed cart, including Buy Now. Check one **InitiateCheckout** with the quoted items and no repeat on quote refresh. Use the mocked checkout or a separately approved environment to validate **AddPaymentInfo** after valid submission, with no credentials in the event.
8. Use mocked or separately approved transaction fixtures for **Purchase**. Confirm a successful COD order produces one event with the backend total. For PAYable, simulate pending, failed, cancelled and refunded states and confirm polling and reloads produce no Purchase. Transition a fresh pending fixture to backend-confirmed paid status and confirm one Purchase using the receipt amount. Reload, revisit and poll concurrently to verify duplicate suppression. Compare a mixed order's bundle quantity, standalone quantity and total against the backend fixture.
9. Use disposable non-production credentials and mock scripts for payment scenarios. For the post-release production check, verify the static frame, consent, public events and diagnostics without submitting an order. Real production orders or artificial production purchase events require separate approval.

## Release file manifest

Apply the tracking changes onto the intended South West integration release. Some of these files also contain pre-existing combo, PAYable and storefront work in the current checkout. Use the tracking hunks when transferring against a different baseline. The manifest does not authorize staging the rest of the checkout. The new Meta runtime files are `metaPixel.js`, `meta-measurement.html` and `meta-measurement.js`.

### Customer frontend

```text
Frontend/Customer/index.html
Frontend/Customer/production.env.example
Frontend/Customer/public/.htaccess
Frontend/Customer/public/meta-measurement.html
Frontend/Customer/public/meta-measurement.js
Frontend/Customer/src/App.vue
Frontend/Customer/src/main.js
Frontend/Customer/src/components/AnalyticsConsent.vue
Frontend/Customer/src/components/combo/ComboConfigurator.vue
Frontend/Customer/src/components/products/ProductCard.vue
Frontend/Customer/src/pages/Checkout.vue
Frontend/Customer/src/pages/ComboOfferDetails.vue
Frontend/Customer/src/pages/ComboOffers.vue
Frontend/Customer/src/pages/Home.vue
Frontend/Customer/src/pages/PaymentResult.vue
Frontend/Customer/src/pages/ProductDetails.vue
Frontend/Customer/src/pages/account/MyOrders.vue
Frontend/Customer/src/pages/auth/Register.vue
Frontend/Customer/src/pages/footer/PrivacyPolicy.vue
Frontend/Customer/src/router/index.js
Frontend/Customer/src/services/analytics.js
Frontend/Customer/src/services/gatewayPayment.js
Frontend/Customer/src/services/gatewayPaymentFlow.js
Frontend/Customer/src/services/metaPixel.js
```

### Backend

```text
Backend/src/services/comboCheckout.js
```

The Meta-specific change in this file is the public `reference` field in `comboQuoteSummary`. The Backend must already contain the compatible combo checkout release and its existing schema. Meta adds no database migration.

### Tests

```text
Backend/src/tests/comboCheckout.test.js
Frontend/Customer/src/services/gatewayReturnVerification.test.mjs
Frontend/Customer/tests/seoAnalytics.test.mjs
Frontend/Customer/tests/shopPagination-browser.test.mjs
```

### Documentation

```text
docs/meta-pixel-release.md
```

## Activation gate

The production-mode build was exercised with local mocks that intercepted SDK, tracking and API traffic. That verifies browser isolation and application event generation. Before advertising activation, confirm in the actual Meta account that the domain and permitted traffic match the data source, the real SDK runs under the measurement frame policy, Test Events accepts the intended event source, and attribution meets campaign requirements. Audit the published GTM container for automatic Google page views, history triggers, consent checks and duplicate Meta tags. Keep the Pixel disabled if these checks are pending or if campaign attribution requires first-party click matching.

Deploy the compatible Backend quote update first, then publish the Customer build, including `.htaccess` and both measurement assets. Build with `VITE_META_PIXEL_ENABLED=false` for an initial rollout if live validation has yet to be approved. A separately authorized verification release can enable the flag after the dashboard checks, with a rollback build prepared. Validate real acceptance with non-purchase events. Use disposable fixtures for purchase lifecycle checks.
