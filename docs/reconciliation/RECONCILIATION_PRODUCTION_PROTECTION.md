# Production protection

| Protected path | SHA-256 retained |
|---|---|
| Backend/src/services/metaPurchase.js | d89ec5ce3897aecb18de22a8101e1dbde80232b91eb0d750ef9d08bbbf70062b |
| Backend/src/services/metaCatalogDirectFeed.js | 4ebca2d309f08986600287970c1aca81b9d8543e1ebb5b0601b38a4f253a1a02 |
| Frontend/Customer/src/components/AnalyticsConsent.vue | 3a6e4a23be5b8d49624de7aefc508028ad817d184c9f0c36cc1462ffb89ec32b |

The production checkout admission, independent inventory, cancellation releases, order emails with fail-safe invoice attachment, sanitized combo descriptions, payment return flows, consent privacy text, ad matching and Purchase identifiers take precedence over older recovery code. No runtime CAPI or Meta catalogue code, credentials, schema, worker configuration, dependency manifest, Admin implementation or payment controller was changed. CAPI regression fixtures use a literal test-only HMAC input and the existing restricted policy. Live configuration, secret and workers were untouched.
