'use strict';

const JSZip = require('jszip');
const { SaxesParser } = require('saxes');
const { capacity } = require('./standardWorkbookLayout');

const rules = {
    Products: { B:'CategoryList', C:'BrandList', D:'ItemTypeList', E:'UnitList', F:'WarrantyList', G:'ConditionList', H:'0', J:'"Active,Inactive"', K:'"Yes,No"' },
    Variants: { A:'ProductNames', J:'0', K:'LocationList', L:'"Yes,No"' },
    Specifications: { A:'ProductNames', B:'SW_VariantLists', C:'SW_RowType', D:'SW_RowType' }
};

// ExcelJS omits invalid defined names while loading. Inspect the original declarations.
async function readNames(bytes) {
    const zip = await JSZip.loadAsync(bytes);
    const parser = new SaxesParser({xmlns:true});
    const names = new Map();
    let name, value;
    parser.on('opentag', tag => {
        if (tag.local === 'definedName') {
            name = tag.attributes.name?.value;
            value = '';
        }
    });
    parser.on('text', text => { if (name) value += text; });
    parser.on('closetag', tag => {
        if (tag.local === 'definedName' && name) {
            names.set(name.toUpperCase(), value);
            name = null;
        }
    });
    parser.write(await zip.file('xl/workbook.xml').async('string')).close();
    return names;
}

async function inspectWorkbook(book, bytes) {
    const warnings = [];
    const MAX_WARNINGS = 200;
    const MAX_LOOKUP_ROWS = 20000;
    let omittedWarnings = 0;

    function warn(message) {
        if (warnings.length < MAX_WARNINGS) {
            warnings.push(message);
        } else {
            omittedWarnings++;
        }
    }
    const names = await readNames(bytes);
    const present = name => names.has(name.toUpperCase());
    const modern = present('SW_Selected') || present('SW_ProductPosition') || present('SW_Parents');
    const specs = book.getWorksheet('Specifications');
    const helper = book.getWorksheet('_Validation');
    if (!helper) warn('The hidden _Validation worksheet is missing.');
    for (const [name, range] of names) {
        if (name.startsWith('_XLNM.') && !range.includes('#REF!')) continue;
        const match = /^'?([^'!]+)'?!\$?([A-Z]+)\$?(\d+)(?::\$?([A-Z]+)\$?(\d+))?$/i.exec(range);
        if (!match || !book.getWorksheet(match[1]) || Number(match[3]) < 1 || Number(match[5] || match[3]) > 1048576) {
            warn('Invalid named range: ' + name + '.');
        }
    }
    const required = new Set(['ProductNames', 'CategoryList','BrandList','ItemTypeList','UnitList','WarrantyList','ConditionList','LocationList']);
    if (specs) for (const n of ['SW_RowType','SW_VariantKeys','SW_VariantLists','SW_Empty','SW_TypeLabels','SW_TypeLists']) required.add(n);
    if (modern) for (const n of ['SW_Selected','SW_ProductPosition','SW_ProductTypes','SW_Names','SW_Parents']) required.add(n);
    for (const n of required) if (!present(n)) warn('Missing dropdown source: ' + n + '.');
    const specRows = modern ? capacity.Specifications : capacity.Variants;
    const sourceLocations = {ProductNames:['Products','A',capacity.Products], SW_RowType:['_Validation','K',specRows],
        SW_VariantKeys:['_Validation','H',capacity.Variants], SW_VariantLists:['_Validation','J',capacity.Products],
        SW_Selected:['Specifications','A',specRows], SW_ProductPosition:['_Validation','L',specRows],
        SW_Parents:['Variants','A',capacity.Variants], SW_Names:['Variants','B',capacity.Variants], SW_ProductTypes:['Products','D',capacity.Products]};
    for (const [n,[sheet,col,rows]] of Object.entries(sourceLocations)) {
        if (present(n) && names.get(n.toUpperCase()).replace(/['$]/g,'').toUpperCase() !== (sheet+'!'+col+'2:'+col+(rows+1)).toUpperCase()) warn(n+' points outside its expected source.');
    }
    for (const sheet of book.worksheets) {
        let broken = 0, first;
        sheet.eachRow(row => row.eachCell(cell => {
            if (/#REF!/i.test(cell.value?.formula || '') || cell.value?.error === '#REF!' || cell.value?.result?.error === '#REF!') {
                broken++; first ||= cell.address;
            }
        }));
        if (broken) warn(sheet.name+' contains '+broken+' broken references, starting at '+first+'.');
    }
    for (const [sheetName, columns] of Object.entries(rules)) {
        const sheet = book.getWorksheet(sheetName);
        if (!sheet) continue;
        const last = 1 + (sheetName === 'Specifications' ? specRows : capacity[sheetName]);
        for (const [col,source] of Object.entries(columns)) {
            let missing = 0, damaged = 0, first;
            for (let r=2;r<=last;r++) {
                const rule = sheet.dataValidations.find(col+r);
                if (!rule) { missing++; first ||= col+r; continue; }
                const formula = String(rule.formulae?.[0] ?? '').replace(/^=/,'');
                const dependent = sheetName === 'Specifications' && 'BCD'.includes(col);
                const valid = dependent ? formula.includes(source) && formula.includes('INDIRECT') && !/#REF!/i.test(formula) &&
                    (formula.match(/\bSW_\w+/gi)||[]).every(present) : formula === source;
                if (!valid || rule.type !== (source === '0' ? 'decimal' : 'list')) { damaged++; first ||= col+r; }
            }
            if (missing || damaged) warn(sheetName+' column '+col+' has '+missing+' cells without validation and '+damaged+' incorrect sources, starting at '+first+'.');
        }
    }
    if (specs && helper) {
        let missing = 0;
        for (let r=2;r<=specRows+1;r++) {
            for (const col of (r<=capacity.Variants+1 ? 'HIJ' : '') + (modern?'KL':'K')) {
                const cell=helper.getCell(col+r);
                if (!cell.value?.formula && !cell.value?.sharedFormula) missing++;
            }
        }
        if (missing) warn(missing+' dropdown helper formulas are missing.');
        const isBlank = value =>
            value === null ||
            value === undefined ||
            (typeof value === 'string' && value.trim() === '');

        const hasItemTypeEntries =
            !isBlank(helper.getCell('C2').value) ||
            !isBlank(
                book.getWorksheet('Reference Lists')
                    ?.getCell('C2').value
            );

        for (const [labelCol, sourceCol] of [['N','O'], ['P','Q']]) {
            const rows = new Set();
            let lookupLimitReached = false;

            function addLookupRow(r) {
                if (rows.has(r)) return;
                if (rows.size >= MAX_LOOKUP_ROWS) {
                    lookupLimitReached = true;
                    return;
                }
                rows.add(r);
            }

            for (const col of [labelCol, sourceCol]) {
                helper.getColumn(col).eachCell((cell, r) => {
                    if (r > 1 && !isBlank(cell.value)) addLookupRow(r);
                });
            }

            // Include expected lookup rows even when both cells
            // have been deleted.
            if (modern) {
                for (const [name, range] of names) {
                    const relevant = labelCol === 'N'
                        ? name === 'SW_TYPELABELS' ||
                          name === 'SW_TYPELISTS'
                        : name.startsWith('SW_T_');

                    if (!relevant) continue;

                    const match =
                        /^'?_Validation'?\!\$?([A-Z]+)\$?(\d+)(?::\$?([A-Z]+)\$?(\d+))?$/i.exec(range);

                    if (!match) continue;

                    const column = match[1].toUpperCase();
                    const first = Number(match[2]);
                    const last = Number(match[4] || match[2]);

                    if (column !== labelCol &&
                        column !== sourceCol) continue;

                    if (match[3] &&
                        match[3].toUpperCase() !== column) continue;

                    if (first < 2 || last < first ||
                        last > 1048576) continue;

                    // Empty item type lists use a single blank
                    // placeholder row. Check for evidence of entries.
                    if (labelCol === 'N' &&
                        first === 2 && last === 2 &&
                        rows.size === 0 &&
                        !hasItemTypeEntries &&
                        ![...names.keys()].some(
                            n => n.startsWith('SW_T_')
                        )) continue;

                    for (let r = first; r <= last; r++) {
                        addLookupRow(r);
                        if (lookupLimitReached) break;
                    }

                    if (lookupLimitReached) break;
                }
            }

            if (lookupLimitReached) {
                warn(
                    'Dropdown lookup inspection limit exceeded in ' +
                    '_Validation columns ' + labelCol + '/' +
                    sourceCol + '. Review a fresh workbook.'
                );
            }

            for (const r of rows) {
                const labelCell = helper.getCell(labelCol + r);
                const sourceCell = helper.getCell(sourceCol + r);

                if (isBlank(labelCell.value)) {
                    warn(
                        'Missing dropdown label at _Validation!' +
                        labelCell.address + '.'
                    );
                }

                if (
                    isBlank(sourceCell.value) ||
                    !present(String(sourceCell.value))
                ) {
                    warn(
                        'Missing dropdown source at _Validation!' +
                        sourceCell.address + '.'
                    );
                }
            }
        }
    }
    if (omittedWarnings) {
        warnings.push(
            omittedWarnings +
            ' additional integrity findings were omitted.'
        );
    }

    return warnings;
}

module.exports = { inspectWorkbook };
