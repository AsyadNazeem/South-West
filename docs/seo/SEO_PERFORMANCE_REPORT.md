> Historical recovery evidence. For current production configuration and acceptance, see the reconciliation reports.

# Mobile performance

## Production baseline investigation

Chrome at 390 × 844 with third-party traffic and non-GET requests blocked. These are short public lab traces, subject to network and catalogue variation. The earlier production audit found LCP of 2.49 s Home, 4.76 s Shop, 5.57 s Offers, 5.62 s Combo Offers and 4.64 s on one product.

| Route | Follow-up LCP | Observed largest element | Observed shift sources |
|---|---:|---|---|
| Home | 5.26 s | Christmas background on storefront | No shift observed on follow-up |
| Shop | 6.00 s | Paragraph | Body and listing main, summed 0.205 |
| Offers | 4.20 s | Christmas background on listing main | Listing main and another source, summed 0.146 |
| Combo Offers | 4.60 s | Paragraph | Listing main and footer, summed 0.707 |
| Sample product | 4.26 s | Christmas background on product main | No shift observed on follow-up |

## Before and after in the local fixture

Separate intercepted Chrome contexts at 390 × 844 with Christmas enabled. Requests for JavaScript were delayed equally in the comparison. Times are milliseconds after navigation. The resource was requested once per route in both builds. Background preload is conditional on Christmas and preserves the original artwork.

| Route | Background request before → after | Observed LCP before → after |
|---|---:|---:|
| Home | 316 → 16 | Unreported → 716 |
| Shop | 128 → 15 | 832 → 276 |
| Offers | 102 → 25 | 284 → 292 |
| Combo Offers | 102 → 16 | 288 → 284 |

A separate controlled case delayed the same six-item combo response by 750 ms. Footer shift was 0.213 before and 0 after. LCP was 460 ms before and 296 ms after. Both builds showed six cards. This is evidence for the specific footer movement reproduced with the fixture. It does not quantify production checkout or campaign behavior.

## Pending performance work

A repeatable staged trace with a realistic populated catalogue, PHP Offers gateway, active countdown, seasonal decorations and cold mobile network is still required. Capture several runs of Home, Shop, Offers, Combo Offers and representative products under an identical test profile. Compare gateway TTFB, LCP resource start/render delay and individual layout shift sources. The production Shop and Offers main shifts have not been reproduced with the same content and timing, so no countdown height or unrelated theme change was made.

Review field data independently. Targets are p75 mobile LCP ≤2.5 s, CLS ≤0.10 and INP ≤200 ms. Field INP and post-release field Core Web Vitals are unavailable for this candidate. [Web Vitals](https://web.dev/articles/vitals) · [LCP measurement guidance](https://web.dev/articles/optimize-lcp)

## Phase 2 repeat measurement

Twenty-one fresh 390 × 844 Chrome contexts used the 447-URL synthetic catalogue fixture, a 768 × 768 WebP media response, six combos, the existing Christmas theme, and the application's active countdown response shape. The countdown was present in all runs. No JavaScript exceptions, HTTP errors or horizontal overflow were recorded. Three samples per route are shown in milliseconds. Blocking is the sum of long-task duration over 50 ms within the observation window.

| Route | LCP samples | CLS samples | Blocking samples | Initial links |
|---|---|---|---|---:|
| Home | 476 / 184 / 264 | 0 / 0 / 0 | 46 / 5 / 31 | 18 |
| Shop | 196 / 164 / 200 | 0 / 0 / 0 | 0 / 0 / 0 | 38 |
| Offers Vue entry | 284 / 188 / 236 | 0 / 0 / 0 | 0 / 0 / 0 | 2 |
| Combo Offers | 232 / 172 / 176 | 0 / 0 / 0 | 0 / 0 / 0 | 0 |
| Product | 744 / 232 / 168 | 0 / 0 / 0 | 247 / 0 / 0 | 4 |
| Category | 316 / 248 / 220 | 0 / 0 / 0 | 112 / 0 / 45 | 8 |
| Brand | 244 / 220 / 392 | 0 / 0 / 0 | 0 / 0 / 0 | 26 |

Zero shifts means no source was identified in these runs. The critical Christmas background remained the observed LCP on several routes and was requested early. Run data is at `/tmp/sw-seo2-perf-countdown.jsonl`. The Offers performance entry served the fixture Vue shell. Active-offer links and freshness were checked separately on the PHP response, so the table excludes PHP upstream latency and the hyperlinks injected by the gateway. The original production observations and Phase 1 tests above remain distinct. None of these timings establish field p75, real network conditions, or LiteSpeed performance.
