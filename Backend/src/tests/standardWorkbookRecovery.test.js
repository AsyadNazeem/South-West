
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');

const { harness } = require('./fixtures/standardProductWorkbook');

const {
    inspectWorkbook
} = require('../services/standardWorkbookIntegrity');

async function createTemplate() {
    const { service } = harness();

    const refs = {
        categories: [{ id: 1, name: 'Accessories' }],
        brands: [{ id: 1, name: 'Test Brand' }],
        units: [{ id: 1, name: 'Piece' }],
        warranties: [],
        locations: [{ id: 1, name: 'Online Stock' }],
        itemTypes: [{ id: 1, name: 'Cable' }],
        assignments: [{
            item_type_id: 1,
            specification: {
                id: 1,
                name: 'Finish',
                data_type: 'select',
                options: ['Matte', 'Gloss']
            }
        }]
    };

    const bytes = await service.template(refs);

    const book = new ExcelJS.Workbook();
    await book.xlsx.load(bytes);

    return { service, refs, bytes, book };
}

async function inspect(book) {
    const bytes = await book.xlsx.writeBuffer();

    const loaded = new ExcelJS.Workbook();
    await loaded.xlsx.load(bytes);

    return inspectWorkbook(loaded, bytes);
}

test('healthy template produces no integrity warnings', async () => {
    const { book, bytes } = await createTemplate();

    const warnings = await inspectWorkbook(book, bytes);

    assert.deepEqual(warnings, []);
});

test('missing dropdown validation is detected', async () => {
    const { book } = await createTemplate();

    book.getWorksheet('Products')
        .dataValidations.remove('B2');

    const warnings = await inspect(book);

    assert.ok(
        warnings.some(warning =>
            /Products column B.*without validation/i.test(warning)
        ),
        JSON.stringify(warnings)
    );
});

test('broken helper formula is detected', async () => {
    const { book } = await createTemplate();

    book.getWorksheet('_Validation').getCell('H2').value = {
        formula: 'IFERROR(#REF!,"")'
    };

    const warnings = await inspect(book);

    assert.ok(
        warnings.some(warning =>
            /_Validation.*broken references/i.test(warning)
        ),
        JSON.stringify(warnings)
    );
});


test('incorrect dropdown source is detected', async () => {
    const { book } = await createTemplate();

    book.getWorksheet('Products').getCell('B2').dataValidation = {
        type: 'list',
        formulae: ['"Wrong,Values"']
    };

    const warnings = await inspect(book);

    assert.ok(
        warnings.some(warning =>
            /Products column B.*[1-9]\d* incorrect sources/i.test(warning)
        ),
        JSON.stringify(warnings)
    );
});

test('missing helper worksheet is detected', async () => {
    const { book } = await createTemplate();

    const helper = book.getWorksheet('_Validation');
    book.removeWorksheet(helper.id);

    const warnings = await inspect(book);

    assert.ok(
        warnings.some(warning =>
            /_Validation worksheet is missing/i.test(warning)
        ),
        JSON.stringify(warnings)
    );
});

test('invalid named range is detected', async () => {
    const JSZip = require('jszip');
    const { bytes } = await createTemplate();

    const zip = await JSZip.loadAsync(bytes);
    const filename = 'xl/workbook.xml';
    const xml = await zip.file(filename).async('string');

    const pattern =
        /(<definedName name="ProductNames">)[\s\S]*?(<\/definedName>)/i;

    assert.match(xml, pattern);

    zip.file(
        filename,
        xml.replace(pattern, '$1#REF!$2')
    );

    const damagedBytes = await zip.generateAsync({
        type: 'nodebuffer'
    });

    const book = new ExcelJS.Workbook();
    await book.xlsx.load(damagedBytes);

    const warnings = await inspectWorkbook(book, damagedBytes);

    assert.ok(
        warnings.some(warning =>
            /Invalid named range: PRODUCTNAMES/i.test(warning)
        ),
        JSON.stringify(warnings)
    );
});

test('missing dropdown helper formula is detected', async () => {
    const { book } = await createTemplate();

    book.getWorksheet('_Validation').getCell('H2').value = null;

    const warnings = await inspect(book);

    assert.ok(
        warnings.some(warning =>
            /[1-9]\d* dropdown helper formulas are missing/i.test(warning)
        ),
        JSON.stringify(warnings)
    );
});


test('deleted item type dropdown source is detected', async () => {
    const { book } = await createTemplate();

    book.getWorksheet('_Validation').getCell('O2').value = null;

    const warnings = await inspect(book);

    assert.ok(
        warnings.includes(
            'Missing dropdown source at _Validation!O2.'
        ),
        JSON.stringify(warnings)
    );
});

test('deleted specification dropdown source is detected', async () => {
    const { book } = await createTemplate();

    book.getWorksheet('_Validation').getCell('Q2').value = null;

    const warnings = await inspect(book);

    assert.ok(
        warnings.includes(
            'Missing dropdown source at _Validation!Q2.'
        ),
        JSON.stringify(warnings)
    );
});

test('deleted item type label is detected', async () => {
    const { book } = await createTemplate();

    book.getWorksheet('_Validation').getCell('N2').value = null;

    const warnings = await inspect(book);

    assert.ok(
        warnings.includes(
            'Missing dropdown label at _Validation!N2.'
        ),
        JSON.stringify(warnings)
    );
});

test('deleted specification label is detected', async () => {
    const { book } = await createTemplate();

    book.getWorksheet('_Validation').getCell('P2').value = null;

    const warnings = await inspect(book);

    assert.ok(
        warnings.includes(
            'Missing dropdown label at _Validation!P2.'
        ),
        JSON.stringify(warnings)
    );
});

test('nonexistent lookup named range is detected', async () => {
    const { book } = await createTemplate();

    book.getWorksheet('_Validation').getCell('Q2').value =
        'SW_NONEXISTENT_SOURCE';

    const warnings = await inspect(book);

    assert.ok(
        warnings.includes(
            'Missing dropdown source at _Validation!Q2.'
        ),
        JSON.stringify(warnings)
    );
});



function populateRecoveryInputs(book) {
    book.getWorksheet('Products').getRow(2).values = [
        'USB Cable',
        'Accessories',
        'Test Brand',
        'Cable',
        'Piece',
        null,
        'New',
        0.125,
        'Recovery test product',
        'Active',
        'No'
    ];

    book.getWorksheet('Variants').getRow(2).values = [
        'USB Cable',
        'CH15',
        500,
        1000,
        950,
        1000,
        1100,
        1100,
        25,
        5,
        'Online Stock',
        'Yes',
        '000123',
        'Black',
        '#000000',
        'White',
        '#FFFFFF'
    ];

    book.getWorksheet('Specifications').getRow(2).values = [
        'USB Cable',
        'CH15',
        'Finish',
        'Matte'
    ];
}

async function recoverWorkbook(service, refs, source) {
    const bytes = await service.template(refs, source);

    const book = new ExcelJS.Workbook();
    await book.xlsx.load(bytes);

    return { book, bytes };
}

test('recovery preserves all supported product data', async () => {
    const { service, refs, book } = await createTemplate();

    populateRecoveryInputs(book);

    const { book: repaired } = await recoverWorkbook(
        service, refs, book
    );

    const original = book.getWorksheet('Products');
    const recovered = repaired.getWorksheet('Products');

    original.getRow(1).eachCell((header, col) => {
        assert.equal(
            recovered.getCell(2, col).value,
            original.getCell(2, col).value,
            `Product field changed: ${header.text}`
        );
    });
});

test('recovery preserves variant prices, stock and colours', async () => {
    const { service, refs, book } = await createTemplate();

    populateRecoveryInputs(book);

    const { book: repaired } = await recoverWorkbook(
        service, refs, book
    );

    const original = book.getWorksheet('Variants');
    const recovered = repaired.getWorksheet('Variants');

    original.getRow(1).eachCell((header, col) => {
        assert.equal(
            recovered.getCell(2, col).value,
            original.getCell(2, col).value,
            `Variant field changed: ${header.text}`
        );
    });

    assert.equal(recovered.getCell('B2').value, 'CH15');
    assert.equal(recovered.getCell('C2').value, 500);
    assert.equal(recovered.getCell('D2').value, 1000);
    assert.equal(recovered.getCell('I2').value, 25);
    assert.equal(recovered.getCell('M2').value, '000123');
    assert.equal(recovered.getCell('O2').value, '#000000');
    assert.equal(recovered.getCell('Q2').value, '#FFFFFF');
});

test('recovery preserves specification assignments', async () => {
    const { service, refs, book } = await createTemplate();

    populateRecoveryInputs(book);

    const { book: repaired } = await recoverWorkbook(
        service, refs, book
    );

    const sheet = repaired.getWorksheet('Specifications');

    assert.equal(sheet.getCell('A2').value, 'USB Cable');
    assert.equal(sheet.getCell('B2').value, 'CH15');
    assert.equal(sheet.getCell('C2').value, 'Finish');
    assert.equal(sheet.getCell('D2').value, 'Matte');
});

test('recovery restores damaged dropdowns and helper formulas', async () => {
    const { service, refs, book } = await createTemplate();

    populateRecoveryInputs(book);

    book.getWorksheet('Products')
        .dataValidations.remove('B2');

    book.getWorksheet('Specifications')
        .dataValidations.remove('B2');

    book.getWorksheet('_Validation').getCell('H2').value = {
        formula: 'IFERROR(#REF!,"")'
    };

    book.getWorksheet('_Validation').getCell('Q2').value = null;

    const originalWarnings = await inspect(book);

    assert.ok(originalWarnings.length > 0);

    const { book: repaired, bytes } = await recoverWorkbook(
        service, refs, book
    );

    const warnings = await inspectWorkbook(repaired, bytes);

    assert.deepEqual(warnings, []);

    assert.equal(
        repaired.getWorksheet('Products')
            .getCell('B2').dataValidation.type,
        'list'
    );

    assert.equal(
        repaired.getWorksheet('Specifications')
            .getCell('B2').dataValidation.type,
        'list'
    );

    assert.equal(
        repaired.getWorksheet('Products')
            .getCell('A2').value,
        'USB Cable'
    );

    assert.equal(
        repaired.getWorksheet('Specifications')
            .getCell('D2').value,
        'Matte'
    );
});

test('recovery does not introduce generated example data', async () => {
    const { service, refs } = await createTemplate();

    const emptySource = new ExcelJS.Workbook();

    const { book: repaired } = await recoverWorkbook(
        service, refs, emptySource
    );

    for (const name of [
        'Products',
        'Variants',
        'Specifications'
    ]) {
        const sheet = repaired.getWorksheet(name);

        sheet.getRow(1).eachCell((header, col) => {
            assert.equal(
                sheet.getCell(2, col).value,
                null,
                `Unexpected example data in ${name}: ${header.text}`
            );
        });
    }
});



test('unsupported columns are recorded in Recovery Notes', async () => {
    const { service, refs, book } = await createTemplate();

    populateRecoveryInputs(book);

    const products = book.getWorksheet('Products');

    products.getCell('L1').value = 'Custom Field';
    products.getCell('L2').value = 'Important custom data';

    const { book: repaired } = await recoverWorkbook(
        service, refs, book
    );

    const notes = repaired.getWorksheet('Recovery Notes');

    assert.ok(notes, 'Recovery Notes worksheet is missing');

    const rows = notes.getSheetValues();

    assert.ok(
        rows.some(row =>
            row &&
            row.includes('Products') &&
            row.includes('L2') &&
            row.includes('Important custom data')
        )
    );

    assert.equal(
        repaired.getWorksheet('Products')
            .getCell('A2').value,
        'USB Cable'
    );
});

test('input formulas are recorded instead of silently imported', async () => {
    const { service, refs, book } = await createTemplate();

    populateRecoveryInputs(book);

    book.getWorksheet('Variants').getCell('C2').value = {
        formula: '250+250',
        result: 500
    };

    const { book: repaired } = await recoverWorkbook(
        service, refs, book
    );

    const notes = repaired.getWorksheet('Recovery Notes');

    assert.ok(notes);

    assert.equal(
        repaired.getWorksheet('Variants')
            .getCell('C2').value,
        null
    );

    assert.ok(
        notes.getSheetValues().some(row =>
            row &&
            row.includes('Variants') &&
            row.includes('C2') &&
            JSON.stringify(row).includes('250+250')
        )
    );
});

test('Excel error values are recorded in Recovery Notes', async () => {
    const { service, refs, book } = await createTemplate();

    populateRecoveryInputs(book);

    book.getWorksheet('Variants').getCell('D2').value = {
        error: '#REF!'
    };

    const { book: repaired } = await recoverWorkbook(
        service, refs, book
    );

    const notes = repaired.getWorksheet('Recovery Notes');

    assert.ok(notes);

    assert.equal(
        repaired.getWorksheet('Variants')
            .getCell('D2').value,
        null
    );

    assert.ok(
        notes.getSheetValues().some(row =>
            row &&
            row.includes('Variants') &&
            row.includes('D2') &&
            JSON.stringify(row).includes('#REF!')
        )
    );
});

test('overflow rows are relocated without losing data', async () => {
    const { service, refs, book } = await createTemplate();

    populateRecoveryInputs(book);

    const products = book.getWorksheet('Products');

    products.getCell('A502').value = 'Overflow Product';
    products.getCell('I502').value = 'Overflow description';

    const { book: repaired } = await recoverWorkbook(
        service, refs, book
    );

    const recovered = repaired.getWorksheet('Products');

    let foundRow;

    recovered.eachRow((row, number) => {
        if (row.getCell(1).value === 'Overflow Product') {
            foundRow = number;
        }
    });

    assert.ok(foundRow);
    assert.ok(foundRow >= 2 && foundRow <= 501);

    assert.equal(
        recovered.getCell(foundRow, 9).value,
        'Overflow description'
    );

    assert.ok(repaired.getWorksheet('Recovery Notes'));
});

test('additional worksheets are reported in Recovery Notes', async () => {
    const { service, refs, book } = await createTemplate();

    populateRecoveryInputs(book);

    const extra = book.addWorksheet('Custom Data');
    extra.getCell('A1').value = 'Important information';

    const { book: repaired } = await recoverWorkbook(
        service, refs, book
    );

    const notes = repaired.getWorksheet('Recovery Notes');

    assert.ok(notes);

    assert.ok(
        notes.getSheetValues().some(row =>
            row &&
            row.includes('Custom Data')
        )
    );

    assert.equal(
        repaired.getWorksheet('Custom Data'),
        undefined
    );

    assert.equal(
        book.getWorksheet('Custom Data')
            .getCell('A1').value,
        'Important information'
    );
});

test('repaired workbook retains workbook structure protection', async () => {
    const JSZip = require('jszip');

    const { service, refs, book } = await createTemplate();

    populateRecoveryInputs(book);

    const { book: repaired, bytes } = await recoverWorkbook(
        service, refs, book
    );

    assert.equal(
        repaired.getWorksheet('_Validation').state,
        'veryHidden'
    );

    const zip = await JSZip.loadAsync(bytes);

    const xml = await zip.file(
        'xl/workbook.xml'
    ).async('string');

    assert.match(xml, /lockStructure="1"/);

    const warnings = await inspectWorkbook(repaired, bytes);

    assert.deepEqual(warnings, []);
});


test('repeated recovery preserves previous Recovery Notes', async () => {
    const { service, refs, book } = await createTemplate();

    populateRecoveryInputs(book);

    const products = book.getWorksheet('Products');

    products.getCell('L1').value = 'Custom Field';
    products.getCell('L2').value = 'Original custom information';

    const { book: firstRecovery } = await recoverWorkbook(
        service, refs, book
    );

    const firstNotes = firstRecovery.getWorksheet('Recovery Notes');

    assert.ok(firstNotes);

    const { book: secondRecovery } = await recoverWorkbook(
        service, refs, firstRecovery
    );

    const secondNotes = secondRecovery.getWorksheet('Recovery Notes');

    assert.ok(secondNotes);

    assert.ok(
        secondNotes.getSheetValues().some(row =>
            row &&
            row.includes('Products') &&
            row.includes('L2') &&
            row.includes('Original custom information')
        )
    );
});

test('overflow data is recorded when all supported rows are occupied', async () => {
    const { service, refs, book } = await createTemplate();

    const products = book.getWorksheet('Products');

    for (let r = 2; r <= 501; r++) {
        products.getCell('A' + r).value = 'Product ' + r;
    }

    products.getCell('A502').value = 'Overflow Product';

    const { book: repaired } = await recoverWorkbook(
        service, refs, book
    );

    const recovered = repaired.getWorksheet('Products');
    const notes = repaired.getWorksheet('Recovery Notes');

    assert.ok(notes);

    for (let r = 2; r <= 501; r++) {
        assert.equal(
            recovered.getCell('A' + r).value,
            'Product ' + r
        );
    }

    assert.equal(recovered.getCell('A502').value, null);

    assert.ok(
        notes.getSheetValues().some(row =>
            row &&
            row.includes('A502') &&
            row.includes('Overflow Product') &&
            JSON.stringify(row).includes('No available input row')
        )
    );
});

test('recovery preserves data at the final supported input rows', async () => {
    const { service, refs, book } = await createTemplate();

    populateRecoveryInputs(book);

    book.getWorksheet('Products')
        .getCell('A501').value = 'Final Product';

    book.getWorksheet('Variants')
        .getCell('B501').value = 'Final Variant';

    book.getWorksheet('Specifications')
        .getCell('D2001').value = 'Matte';

    const { book: repaired } = await recoverWorkbook(
        service, refs, book
    );

    assert.equal(
        repaired.getWorksheet('Products')
            .getCell('A501').value,
        'Final Product'
    );

    assert.equal(
        repaired.getWorksheet('Variants')
            .getCell('B501').value,
        'Final Variant'
    );

    assert.equal(
        repaired.getWorksheet('Specifications')
            .getCell('D2001').value,
        'Matte'
    );
});

test('recovery matches reordered columns using header names', async () => {
    const { service, refs } = await createTemplate();

    const source = new ExcelJS.Workbook();
    const products = source.addWorksheet('Products');

    products.addRow([
        'Description',
        'Brand',
        'Product Name',
        'Category'
    ]);

    products.addRow([
        'Reordered product description',
        'Test Brand',
        'Reordered Product',
        'Accessories'
    ]);

    const { book: repaired } = await recoverWorkbook(
        service, refs, source
    );

    const recovered = repaired.getWorksheet('Products');

    assert.equal(
        recovered.getCell('A2').value,
        'Reordered Product'
    );

    assert.equal(
        recovered.getCell('B2').value,
        'Accessories'
    );

    assert.equal(
        recovered.getCell('C2').value,
        'Test Brand'
    );

    assert.equal(
        recovered.getCell('I2').value,
        'Reordered product description'
    );
});



test('simultaneously deleted item type lookup pair is detected', async () => {
    const { book } = await createTemplate();

    const helper = book.getWorksheet('_Validation');

    helper.getCell('N2').value = null;
    helper.getCell('O2').value = null;

    const warnings = await inspect(book);

    assert.ok(
        warnings.includes(
            'Missing dropdown label at _Validation!N2.'
        ),
        JSON.stringify(warnings)
    );

    assert.ok(
        warnings.includes(
            'Missing dropdown source at _Validation!O2.'
        ),
        JSON.stringify(warnings)
    );
});

test('simultaneously deleted specification lookup pair is detected', async () => {
    const { book } = await createTemplate();

    const helper = book.getWorksheet('_Validation');

    helper.getCell('P2').value = null;
    helper.getCell('Q2').value = null;

    const warnings = await inspect(book);

    assert.ok(
        warnings.includes(
            'Missing dropdown label at _Validation!P2.'
        ),
        JSON.stringify(warnings)
    );

    assert.ok(
        warnings.includes(
            'Missing dropdown source at _Validation!Q2.'
        ),
        JSON.stringify(warnings)
    );
});


test('empty item type and specification lists produce no warnings', async () => {
    const { service, refs } = await createTemplate();

    refs.itemTypes = [];
    refs.assignments = [];

    const bytes = await service.template(refs);

    const book = new ExcelJS.Workbook();
    await book.xlsx.load(bytes);

    const warnings = await inspectWorkbook(book, bytes);

    assert.deepEqual(warnings, []);
});

test('item type without specifications produces no warnings', async () => {
    const { service, refs } = await createTemplate();

    refs.assignments = [];

    const bytes = await service.template(refs);

    const book = new ExcelJS.Workbook();
    await book.xlsx.load(bytes);

    const warnings = await inspectWorkbook(book, bytes);

    assert.deepEqual(warnings, []);
});

test('multiple item types with mixed specification assignments are healthy', async () => {
    const { service, refs } = await createTemplate();

    refs.itemTypes.push({
        id: 2,
        name: 'Charger'
    });

    const bytes = await service.template(refs);

    const book = new ExcelJS.Workbook();
    await book.xlsx.load(bytes);

    const helper = book.getWorksheet('_Validation');

    assert.equal(helper.getCell('N3').value, 'Charger');
    assert.equal(helper.getCell('O3').value, 'SW_Empty');

    const warnings = await inspectWorkbook(book, bytes);

    assert.deepEqual(warnings, []);
});

test('recovery supports older workbooks without a Specifications worksheet', async () => {
    const { service, refs, book } = await createTemplate();

    populateRecoveryInputs(book);

    book.removeWorksheet(
        book.getWorksheet('Specifications').id
    );

    const { book: repaired, bytes } = await recoverWorkbook(
        service, refs, book
    );

    assert.equal(
        repaired.getWorksheet('Products')
            .getCell('A2').value,
        'USB Cable'
    );

    assert.equal(
        repaired.getWorksheet('Variants')
            .getCell('B2').value,
        'CH15'
    );

    const specifications =
        repaired.getWorksheet('Specifications');

    assert.ok(specifications);

    assert.equal(
        specifications.getCell('A2').value,
        null
    );

    assert.deepEqual(
        await inspectWorkbook(repaired, bytes),
        []
    );
});

test('recovery supports older workbooks without colour columns', async () => {
    const { service, refs, book } = await createTemplate();

    populateRecoveryInputs(book);

    const variants = book.getWorksheet('Variants');

    for (let col = 14; col <= 17; col++) {
        variants.getCell(1, col).value = null;
        variants.getCell(2, col).value = null;
    }

    const { book: repaired, bytes } = await recoverWorkbook(
        service, refs, book
    );

    const recovered = repaired.getWorksheet('Variants');

    assert.equal(recovered.getCell('B2').value, 'CH15');
    assert.equal(recovered.getCell('C2').value, 500);
    assert.equal(recovered.getCell('D2').value, 1000);
    assert.equal(recovered.getCell('I2').value, 25);
    assert.equal(recovered.getCell('M2').value, '000123');

    for (let col = 14; col <= 17; col++) {
        assert.ok(recovered.getCell(1, col).value);
        assert.equal(recovered.getCell(2, col).value, null);
    }

    assert.deepEqual(
        await inspectWorkbook(repaired, bytes),
        []
    );
});

test('deleted lookup pair for a single item type without specifications is detected', async () => {
    const { service, refs } = await createTemplate();
    refs.assignments = [];

    const bytes = await service.template(refs);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(bytes);

    const helper = book.getWorksheet('_Validation');

    assert.equal(helper.getCell('O2').value, 'SW_Empty');

    helper.getCell('N2').value = null;
    helper.getCell('O2').value = null;

    const warnings = await inspect(book);

    assert.ok(warnings.some(w =>
        w.includes('Missing dropdown label at _Validation!N2')
    ));

    assert.ok(warnings.some(w =>
        w.includes('Missing dropdown source at _Validation!O2')
    ));
});

test('integrity warning responses are bounded', async () => {
    const { book } = await createTemplate();
    const helper = book.getWorksheet('_Validation');

    for (let r = 3; r <= 350; r++) {
        helper.getCell('N' + r).value = 'Damaged lookup ' + r;
        helper.getCell('O' + r).value = 'MissingNamedRange';
    }

    const warnings = await inspect(book);

    assert.ok(warnings.length <= 201);

    assert.ok(warnings.some(w =>
        w.includes('additional integrity findings were omitted')
    ));
});

test('oversized lookup ranges produce a bounded inspection warning', async () => {
    const { bytes } = await createTemplate();
    const JSZip = require('jszip');
    const zip = await JSZip.loadAsync(bytes);

    let xml = await zip.file('xl/workbook.xml').async('string');

    const pattern = /(<definedName name="SW_TypeLabels">)[^<]+(<\/definedName>)/;

    assert.match(xml, pattern);

    xml = xml.replace(
        pattern,
        (_, opening, closing) =>
            opening + "'_Validation'!$N$2:$N$1048576" + closing
    );

    zip.file('xl/workbook.xml', xml);

    const damagedBytes = await zip.generateAsync({
        type: 'nodebuffer'
    });

    // Use the original loaded workbook to test the integrity
    // inspector without expanding the malformed ExcelJS range.
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(bytes);

    const warnings = await inspectWorkbook(book, damagedBytes);

    assert.ok(warnings.length <= 201);

    assert.ok(warnings.some(w =>
        w.includes('Dropdown lookup inspection limit exceeded')
    ));
});
