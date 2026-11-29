'use strict';

const JSZip = require('jszip');

const businessRows = 500;
const capacity = Object.freeze({
    Products: businessRows,
    Variants: businessRows,
    Specifications: businessRows * 4
});

async function protectTemplate(book) {
    for (const sheet of book.worksheets) {
        const rows = capacity[sheet.name];
        if (rows) {
            const columns = sheet.getRow(1).cellCount;
            for (let r = 2; r <= rows + 1; r++) {
                for (let c = 1; c <= columns; c++) sheet.getCell(r, c).protection = { locked: false };
            }
        }
        await sheet.protect();
    }
    return writeProtectedWorkbook(book);
}

// ExcelJS 4.4 does not serialize workbook structure protection or calculation mode.
// Insert these standard OOXML properties after ExcelJS has written the worksheets.
async function writeProtectedWorkbook(book) {
    const zip = await JSZip.loadAsync(await book.xlsx.writeBuffer());
    const file = 'xl/workbook.xml';
    const xml = await zip.file(file).async('string');
    zip.file(file, xml.replace(/<(bookViews|sheets)>/, '<workbookProtection lockStructure="1"/><$1>')
        .replace('<calcPr ', '<calcPr calcMode="auto" forceFullCalc="1" '));
    return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

module.exports = { businessRows, capacity, protectTemplate, writeProtectedWorkbook };
