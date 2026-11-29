# Standard bulk upload dropdowns

## Findings from the two Downloads workbooks

The original Standard download contained overlapping validation declarations. For example, Variants column A had both A2:A501 and A10:A501. ExcelJS compressed individual cell rules in address-string order and emitted overlapping rectangles. The fresh generator covered row 2 through 501. It did not generate the later gaps or row 512.

In the affected workbook, Variants had only A14:A501. Specifications A started at 30, B covered B9 and B30:B512, and C and D extended to 512 while SW_RowType stopped at 501. Products had a category rule on D8 and several missing blocks. The helper formulas in H2:H6 and K2:K11 contained literal #REF! references. IFERROR converted these failures to empty lists. A missing validation rule also removed the arrow itself.

The original helpers pointed directly at individual editable cells and the sheets allowed structural edits. Moving or deleting cells can redirect or invalidate those references. The saved file establishes the damage but cannot identify the exact sequence of editing commands. Text drag-fill can also increment names. Use copy for an exact duplicate and review the literal names after filling.

## Changes and capacities

| Worksheet | Editable rows | Contents |
| --- | --- | --- |
| Products | 2–501 | 500 product slots |
| Variants | 2–501 | 500 variant slots, including four optional colour columns |
| Specifications | 2–2001 | 2,000 common or variant-specific facts |

The existing import limit of 500 populated Products and Variants rows **combined** applies. The specification allowance is additional. The importer counts populated rows, so it still reads older sparse files.

The generator now writes a single contiguous validation range per validated column. The same capacity configuration determines helper extents, unlocked cells and source ranges. Helpers index named input columns by position. Product matching uses literal equality, including wildcard characters, and an ambiguous product yields an empty dependent list. The variant list groups interleaved rows by parent. Specification lists resolve through the selected product's item type, then the assigned specification. Free-text values remain editable. The workbook requests automatic calculation and recalculation on opening.

All input cells within the supported rectangles are unlocked. Headers, reference data and helpers are protected, the helper sheet is very hidden, and workbook structure is locked. Protection prevents accidental structural changes. Administrators can deliberately remove it. The generated file uses standard XLSX with no macros. ExcelJS omits workbook structure protection and explicit calculation mode when writing, so the service serializes those two workbook properties after generation.

## Normal paste and recovery

Use Command-V on Mac or Ctrl-V on Windows in the input cells. Clear contents to reuse rows. After changing a product or variant, review dependent values already entered. Excel can preserve old values when a dropdown source changes.

**Formatted paste can remove or replace a dropdown.** In Excel for Mac, a foreign Excel range with its own validation preserved the destination category rule in the tested case. An HTML table removed the category, brand and item-type rules in its destination row. Saving and clearing the contents did not restore them. Unrestricted paste and preservation of every native dropdown cannot both be guaranteed across clipboard formats and Excel versions. The accepted workflow keeps normal paste and validates literal data on upload. Microsoft describes the underlying paste and validation behaviour in [Paste options](https://support.microsoft.com/en-us/excel/paste-options?nochrome=true) and [More on data validation](https://support.microsoft.com/en-us/excel/more-on-data-validation).

For an old or damaged template, keep the original. If the headers and data are intact, upload it and review all reported errors before confirmation. A missing arrow does not remove the entered value. To recover the dropdowns, download a fresh template **after this change is deployed**, then transfer only the three input sheets' data rows. Plain tab-separated text can be pasted normally when the source cells carry damaged rules. Verify the product, variant and specification choices before continuing. Old templates lacking Specifications still work for item types without required assignments. For required assignments, use a current template and supply the missing facts.

The backend rejects unknown parents, duplicates, stale variant/type assignments, invalid options, invalid typed facts and missing required specifications. A common value satisfies a required assignment for every variant. Otherwise each variant needs its own value. Confirmation rechecks active assignments inside each product transaction. An internally valid selection that was accidentally changed to another valid value still needs administrator review.

## Verification

- 59 Standard workbook and import tests passed, including the isolated MySQL commit, rollback and retry test. The synthetic damaged fixture reproduces the fragmented parent/variant validation and 15 broken helper references without copying catalogue data. The remaining tests inspect every editable cell, validated column, named range and helper row and exercise old headers, multiple variants and multiple facts.
- The full backend run had 498 passes, eight failures and one skip. The eight failures also reproduced on the unchanged project revision and concern checkout, cart and media responses. The skipped warranty integration test was not configured. The import integration test's storefront assertion now checks the component HEX values in the existing combined colour swatch.
- Actual Microsoft Excel for Mac opened the generated files. Normal multi-cell text paste, cross-sheet copy, foreign workbook paste with formatting and validation, clear, parent replacement, save and reopen were exercised. For a product containing a space, asterisk, question mark and digit, Excel displayed Short and Long on Specifications row 2001. Replacing the parent with Module offered Basic in the replacement test. Finish offered Gloss and Matte. The protected sheet disabled the Insert and Delete commands.
- The final generator was tested with Products and Variants populated through row 501, blank intervening rows, and a variant fact on Specifications row 2001. The Excel-saved file went through the actual preview and confirmation services in an isolated database. Three products and four variants passed, and the selected variant stored Finish = Matte. This exercised the service rather than a production browser upload.
- The formatted HTML test used a clipboard HTML table. A direct copy from the ChatGPT or a particular website interface has not been separately certified. Clipboard payloads can vary. No frontend source changed and no frontend build was required.

## Outstanding desktop checks

Windows Excel is unavailable on the verification host. On Windows, repeat the following with an isolated catalogue. Also use these steps for any deployed Excel build or actual clipboard source that needs acceptance.

1. Download through Admin. Enter two products of different item types and interleave at least two variants for one parent. Include blank rows, a long name and literal punctuation.
2. Paste multi-row, multi-column values from ChatGPT, a web table and a second workbook using ordinary paste. Repeat with source formatting and foreign validation. Verify the actual values and open each destination dropdown. Record any lost or substituted lists and the Excel version.
3. Verify the variant, specification and value options at the first, middle and last supported rows. Enter a free-text value. Replace or clear a parent and verify its new list. Retain a stale selection and a missing required fact to check the upload errors.
4. Try inserting, moving and deleting input rows and editing headers. Confirm that normal editing in the unlocked rectangle still works. Save, close and reopen. Test a large batch and a 255-character name in the desktop application.
5. Upload through the test Admin UI, correct the reported fields, confirm the import and inspect the created records. Repeat with an earlier Standard template.

## Files changed

- Backend/package.json and Backend/package-lock.json declare the ZIP library already used by ExcelJS.
- Backend/src/services/standardWorkbookLayout.js owns capacities, protections and workbook properties.
- Backend/src/services/bulkProductImportService.js generates validations, preserves structure in generated error reports and validates uploads.
- Backend/src/services/bulkSpecificationWorkbook.js builds dependent sources.
- Backend/src/services/bulkSpecificationImport.js checks required assignments and confirmation.
- Backend/src/tests/bulkSpecificationImport.test.js, bulkSpecificationImport.mysql.test.js, bulkProductImportWorkbook.test.js and standardProductWorkbook.test.js cover the workbook and revised contract.
- This report documents desktop observations and recovery.

The change is confined to the Standard import. Pricing, SKU generation, inventory writes, product architecture, database schema and API endpoints retain their existing implementations.
