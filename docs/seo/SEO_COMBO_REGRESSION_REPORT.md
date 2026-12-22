> Historical recovery evidence. For current production configuration and acceptance, see the reconciliation reports.

# Phase 2 combo catalogue regression

The apparent price failure was an assertion that the homepage returned seven eligible offers. It returned 12 because the featured query applied its limit without filtering on the offer homepage flag. The Backend now applies the predicate only for homepage placement. Normal browse, availability, stock, checkout and pricing logic are preserved.

The fixture verifies fixed LKR 6,000 against LKR 9,000 standalone, LKR 3,000 savings, 33% advertised savings, and the in-stock variable range LKR 6,500–7,250. The price remains the combo base plus selected variant additions with stock and eligibility checked by the Backend. The test also verifies guest and registered cart/checkout, mixed COD, simulated card settlement, quantities and inventory. Frontend formats the authoritative amounts in LKR.

The thumbnail assertion expected width 480. A 900 × 720 source fitted without enlargement inside a 960 × 480 box correctly produces width 600 and height 480. The corrected assertion checks both dimensions. Existing CSS sizing and image transforms are preserved. For Chrome the fixture seeds the explicit combo homepage section and checks the selected Travel variant using the current pricing list.

Decoded catalogue card image boxes at 320, 360, 390, 768, 1024 and 1440 px were 130, 150, 165, 156, 167 and 250 px square respectively. Each computed object fit was contain, all six images decoded, and no horizontal overflow or layout shifts were observed in this fixture. These dimensions describe responsive display boxes. The 600 × 480 assertion describes the encoded server response.

Additional browser fixture defects found when enabling the full suite were addressed at their source. Search validation now uses the supported listing query URL. The fixture seeds the configured homepage section, serves the countdown response, rejects optional cookies before testing checkout, and waits until the authoritative combo preview enables purchase before attempting duplicate clicks.

Final full disposable MySQL and Chromium run passed all 12 checks, with zero failures and zero skips. Log: `/tmp/sw-seo2-combo-verified.log`.
