'use strict';

const fs = require('node:fs');
const path = require('node:path');

const {
    discoverCatalogueIdentifiers,
    summarizeDiscovery
} = require('../src/services/merchantIdentifierDiscovery');

function loadCatalogue(filename) {
    const text = fs.readFileSync(filename, 'utf8');

    try {
        const data = JSON.parse(text);

        if (Array.isArray(data)) return data;
        if (Array.isArray(data.offers)) return data.offers;
    } catch {}

    for (const line of text.split(/\r?\n/).reverse()) {
        if (!line.trim().startsWith('{')) continue;

        try {
            const data = JSON.parse(line);

            if (Array.isArray(data.offers)) {
                return data.offers;
            }
        } catch {}
    }

    throw new Error('No catalogue rows found');
}

function csvValue(value) {
    let text = String(value ?? '');

    if (/^[\s]*[=+\-@]/.test(text)) {
        text = "'" + text;
    }

    return '"' + text.replace(/"/g, '""') + '"';
}

function writeCsv(filename, rows) {
    const fields = [
        'offerId',
        'variantId',
        'productName',
        'variantName',
        'brand',
        'suggestedMpn',
        'candidates',
        'status',
        'reason',
        'automaticallyVerified'
    ];

    const lines = [fields.join(',')];

    for (const row of rows) {
        lines.push(fields.map(field => {
            const value = row[field];

            return csvValue(
                Array.isArray(value)
                    ? value.join(' | ')
                    : value
            );
        }).join(','));
    }

    fs.writeFileSync(
        filename,
        '\uFEFF' + lines.join('\n') + '\n',
        { mode: 0o600, flag: 'wx' }
    );
}

function main() {
    const input = process.argv[2];
    const output = process.argv[3];

    if (!input || !output) {
        throw new Error(
            'Usage: node scripts/merchant-identifiers.js INPUT_JSON OUTPUT_DIRECTORY'
        );
    }

    const rows = loadCatalogue(input);
    const results = discoverCatalogueIdentifiers(rows);
    const summary = summarizeDiscovery(results);

    fs.mkdirSync(output, {
        recursive: true,
        mode: 0o700
    });

    const report = {
        generatedAt: new Date().toISOString(),
        readOnly: true,
        summary,
        results
    };

    fs.writeFileSync(
        path.join(output, 'discovery-report.json'),
        JSON.stringify(report, null, 2),
        { mode: 0o600, flag: 'wx' }
    );

    writeCsv(
        path.join(output, 'all-variants.csv'),
        results
    );

    writeCsv(
        path.join(output, 'identifier-candidates.csv'),
        results.filter(row => row.status === 'candidate')
    );

    writeCsv(
        path.join(output, 'manual-review.csv'),
        results.filter(row => row.status === 'manual_review')
    );

    console.log('===== IDENTIFIER DISCOVERY =====');
    console.log(JSON.stringify(summary, null, 2));
    console.log('Reports:', path.resolve(output));
    console.log('Database modifications: 0');
    console.log('Google submissions: 0');
}

try {
    main();
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
}
