'use strict';

const { capacity } = require('./standardWorkbookLayout');
const label = value => String(value ?? '').trim().toLowerCase();

function transferInputs(source, target) {
    let notes;
    function note(sheet, cell, reason, value) {
        if (!notes) {
            notes = target.addWorksheet('Recovery Notes');
            notes.columns = [{header:'Original sheet',width:26},{header:'Cell',width:14},{header:'Reason',width:72},{header:'Original content',width:65}];
        }
        // Split long serialized objects across rows to stay inside Excel's cell text limit.
        const content = typeof value === 'string' ? value : JSON.stringify(value) ?? '';
        for (let pos=0;pos<Math.max(1,content.length);pos+=30000) notes.addRow([sheet,cell,reason,content.slice(pos,pos+30000)]);
    }
    for (const [name, limit] of Object.entries(capacity)) {
        const dst = target.getWorksheet(name), src = source.getWorksheet(name);
        dst.getRow(2).eachCell(cell => { cell.value = null; }); // remove generated examples
        if (!src) continue;
        const headers = dst.getRow(1).values.map(label);
        const cols = new Map(), seen = new Set();
        src.getRow(1).eachCell(cell => {
            const idx = headers.indexOf(label(cell.text));
            if (idx > 0 && !seen.has(idx)) { cols.set(cell.col,idx); seen.add(idx); }
        });
        const occupied = new Set();
        src.eachRow((row,r) => { if (r>1 && r<=limit+1) occupied.add(r); });
        let free = 2;
        src.eachRow((row,r) => {
            if (r===1) return;
            let dest = r;
            if (r>limit+1) {
                while (occupied.has(free)) free++;
                dest = free++;
                if (dest<=limit+1) note(name,String(r),'Moved into supported row '+dest+'.','');
            }
            row.eachCell(cell => {
                const value = cell.value, col = cols.get(cell.col);
                if (!col || dest>limit+1 || cell.type === 1 || value?.formula || value?.sharedFormula || value?.error) {
                    const reason = !col ? 'Unmapped or repeated column: '+src.getCell(1,cell.col).text :
                        dest>limit+1 ? 'No available input row.' : 'Formula, merged cell or Excel error requires manual review.';
                    note(name,cell.address,reason,value);
                    return;
                }
                const out = dst.getCell(dest,col);
                out.value = value;
                if (cell.numFmt) out.numFmt = cell.numFmt;
            });
        });
    }
    for (const sheet of source.worksheets) {
        if (sheet.name === 'Recovery Notes') {
            sheet.eachRow((row, r) => {
                if (r === 1) return;

                note(
                    row.getCell(1).text,
                    row.getCell(2).text,
                    row.getCell(3).text,
                    row.getCell(4).value
                );
            });
            continue;
        }

        if (!target.getWorksheet(sheet.name)) {
            note(sheet.name,'','Additional worksheet retained in the original file. Its contents were not copied into import fields.','');
        }
    }
    if (notes) target.views = [{activeTab:target.worksheets.indexOf(notes)}];
    return Boolean(notes);
}
module.exports = { transferInputs };
