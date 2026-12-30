'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {spawnSync} = require('node:child_process');

const {
    verifyCatalogueIdentifiers
} = require('../src/services/merchantIdentifierVerification');

function readJson(filename) {
    return JSON.parse(fs.readFileSync(filename, 'utf8'));
}

function validEvidenceFile(page, directory) {
    try {
        if (
            typeof page.sourceUrl !== 'string' ||
            !/^[a-f0-9]{64}$/.test(page.sha256 || '')
        ) {
            return false;
        }

        const filename = createHash('sha256')
            .update(page.sourceUrl)
            .digest('hex') + '.html';

        const location = path.join(directory, filename);
        const stat = fs.lstatSync(location);

        if (
            !stat.isFile() ||
            stat.isSymbolicLink() ||
            stat.size < 1 ||
            stat.size > 4 * 1024 * 1024
        ) {
            return false;
        }

        const content = fs.readFileSync(location);

        const actualHash = createHash('sha256')
            .update(content)
            .digest('hex');

        return actualHash === page.sha256;
    } catch {
        return false;
    }
}

function recheckEvidence(page, directory, model) {
    if (!validEvidenceFile(page, directory)) {
        return false;
    }

    try {
        const filename = createHash('sha256')
            .update(page.sourceUrl)
            .digest('hex') + '.html';

        const collector = path.join(
            __dirname,
            'merchant-manufacturer-collect.py'
        );

        const python = `
import importlib.util
import json
import sys
from pathlib import Path

spec = importlib.util.spec_from_file_location(
    "collector", sys.argv[1]
)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

if not module.product_url(sys.argv[3]):
    raise ValueError("Untrusted product URL")

result = module.inspect_page(
    Path(sys.argv[2]).read_bytes(),
    sys.argv[3],
    sys.argv[4]
)

print(json.dumps(result))
`;

        const result = spawnSync(
            'python3',
            [
                '-c',
                python,
                collector,
                path.join(directory, filename),
                page.sourceUrl,
                model
            ],
            {
                encoding: 'utf8',
                timeout: 5000,
                maxBuffer: 1024 * 1024,
                env: {
                    ...process.env,
                    PYTHONDONTWRITEBYTECODE: '1'
                }
            }
        );

        if (result.error || result.status !== 0) {
            return false;
        }

        const extracted = JSON.parse(result.stdout);

        return (
            extracted.status === 'evidence_candidate' &&
            extracted.sha256 === page.sha256 &&
            extracted.record?.mpn === model &&
            extracted.record?.brand === page.record?.brand &&
            extracted.record?.productName ===
                page.record?.productName &&
            extracted.record?.sourceUrl ===
                page.record?.sourceUrl &&
            validModelField(
                extracted.matchingModelFields,
                model
            )
        );
    } catch {
        return false;
    }
}

function validModelField(fields, model) {
    if (!Array.isArray(fields)) return false;

    const normalize = value =>
        String(value || '')
            .trim()
            .replace(/\s+/g, ' ')
            .toUpperCase();

    return fields.some(field => {
        const match = normalize(field).match(
            /^(?:MODEL(?:\s*(?:NO\.?|NUMBER))?|PRODUCT MODEL|ITEM MODEL)\s*[:：]?\s*(.+)$/
        );

        return match &&
            normalize(match[1]) === normalize(model);
    });
}

function csvValue(value) {
    let text = String(value ?? '');

    if (/^[\s]*[=+\-@]/.test(text)) {
        text = "'" + text;
    }

    return '"' + text.replace(/"/g, '""') + '"';
}

function writeJson(filename, value) {
    fs.writeFileSync(
        filename,
        JSON.stringify(value, null, 2),
        {flag: 'wx', mode: 0o600}
    );
}

function main() {
    const [
        discoveryFile,
        collectionFile,
        outputDirectory
    ] = process.argv.slice(2);

    if (!discoveryFile || !collectionFile || !outputDirectory) {
        throw new Error(
            'Usage: node merchant-identifier-verify.js ' +
            '<discovery.json> <collection.json> <output>'
        );
    }

    const discovery = readJson(discoveryFile);
    const collection = readJson(collectionFile);
    const evidenceDirectory = path.dirname(
        path.resolve(collectionFile)
    );

    if (
        !Array.isArray(discovery.results) ||
        !Array.isArray(collection.results)
    ) {
        throw new Error('Invalid input reports');
    }

    const candidates = discovery.results.filter(
        row =>
            String(row.brand).toLowerCase() === 'ldnio' &&
            row.status === 'candidate'
    );

    const results = [];

    for (const candidate of candidates) {
        const entries = collection.results.filter(
            row =>
                row.offerId === candidate.offerId &&
                String(row.variantId) ===
                    String(candidate.variantId) &&
                row.model === candidate.suggestedMpn
        );

        const records = [];

        for (const entry of entries) {
            for (const page of entry.pages || []) {
                if (
                    page.status !== 'evidence_candidate' ||
                    !page.record ||
                    page.record.mpn !== candidate.suggestedMpn ||
                    page.record.sourceUrl !== page.sourceUrl ||
                    !/^[a-f0-9]{64}$/.test(page.sha256 || '') ||
                    !page.matchingHeadings?.includes(
                        page.record.productName
                    ) ||
                    !validModelField(
                        page.matchingModelFields,
                        candidate.suggestedMpn
                    ) ||
                    !recheckEvidence(
                        page,
                        evidenceDirectory,
                        candidate.suggestedMpn
                    )
                ) {
                    continue;
                }

                records.push(page.record);
            }
        }

        const [result] = verifyCatalogueIdentifiers(
            [candidate],
            records
        );

        results.push(result);
    }

    const queue = results
        .filter(row => row.status === 'evidence_candidate')
        .map(row => {
            const evidence = row.evidence[0];

            const proposedEvidence = [
                'Manufacturer catalogue model match',
                `MPN: ${evidence.mpn}`,
                `Source: ${evidence.sourceUrl}`,
                `Collected: ${evidence.checkedAt.slice(0, 10)}`
            ].join('. ');

            return {
                offerId: row.offerId,
                variantId: row.variantId,
                brand: row.brand,
                productName: row.productName,
                variantName: row.variantName,
                proposedMpn: evidence.mpn,
                manufacturerProductName:
                    evidence.manufacturerProductName,
                sourceUrl: evidence.sourceUrl,
                checkedAt: evidence.checkedAt,
                proposedEvidence,
                evidenceFingerprint:
                    row.evidenceFingerprint,
                approvalStatus: 'pending',
                automaticallyVerified: false
            };
        });

    const summary = {
        candidates: candidates.length,
        evidenceCandidates: queue.length,
        manualReview: results.length - queue.length,
        automaticallyVerified: 0,
        databaseModifications: 0,
        googleSubmissions: 0
    };

    fs.mkdirSync(outputDirectory, {
        mode: 0o700,
        recursive: false
    });

    writeJson(
        path.join(outputDirectory, 'verification-report.json'),
        {
            generatedAt: new Date().toISOString(),
            readOnly: true,
            summary,
            results
        }
    );

    writeJson(
        path.join(outputDirectory, 'approval-queue.json'),
        queue
    );

    const fields = [
        'offerId',
        'variantId',
        'brand',
        'productName',
        'variantName',
        'proposedMpn',
        'manufacturerProductName',
        'sourceUrl',
        'checkedAt',
        'proposedEvidence',
        'evidenceFingerprint',
        'approvalStatus'
    ];

    const csv = [
        fields.join(','),
        ...queue.map(row =>
            fields.map(field => csvValue(row[field])).join(',')
        )
    ].join('\n');

    fs.writeFileSync(
        path.join(outputDirectory, 'approval-queue.csv'),
        '\uFEFF' + csv + '\n',
        {flag: 'wx', mode: 0o600}
    );

    console.log(JSON.stringify(summary, null, 2));
    console.log('Output:', outputDirectory);
}

module.exports = {
    validEvidenceFile,
    validModelField,
    recheckEvidence
};

if (require.main === module) {
    try {
        main();
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
