'use strict';

const {
    syncCatalogueSources
} = require('../src/services/catalogueR2Sync');

const {
    collectCatalogImageSources
} = require('../src/services/metaCatalogImagePreparation');

async function main() {
    const args = process.argv.slice(2);

    const apply = args.includes('--apply');
    const all = args.includes('--all');

    const limitArg = args.find(
        arg => arg.startsWith('--limit=')
    );

    const limit = limitArg
        ? Number(limitArg.split('=')[1])
        : 5;

    const sources = args.filter(
        arg => !arg.startsWith('--')
    );

    const unknown = args.filter(arg =>
        arg.startsWith('--') &&
        arg !== '--apply' &&
        arg !== '--all' &&
        !arg.startsWith('--limit=')
    );

    if (unknown.length) {
        throw new Error('Unknown command arguments');
    }

    if (
        !Number.isSafeInteger(limit) ||
        limit <= 0
    ) {
        throw new Error('Invalid synchronization limit');
    }

    if (all && sources.length) {
        throw new Error(
            'Use --all or explicit source URLs, not both'
        );
    }

    let urls = sources;
    let db;

    try {
        if (all) {
            db = require('../src/models');

            const {
                metaCatalog
            } = require('../src/services/metaCatalog');

            const rows = await metaCatalog();

            urls = collectCatalogImageSources(rows).urls;
        }

        if (!urls.length) {
            throw new Error('No catalogue image sources');
        }

        urls = [...new Set(urls)];

        const selected = limitArg || !all
            ? urls.slice(0, limit)
            : urls;

        console.log(JSON.stringify({
            mode: apply ? 'apply' : 'dry-run',
            available: urls.length,
            selected: selected.length
        }, null, 2));

        if (!apply) {
            console.log(selected.join('\n'));
            console.log('DRY RUN: No images uploaded.');
            return;
        }

        const result = await syncCatalogueSources(
            selected,
            {
                onProgress(stats) {
                    console.log(
                        `[${stats.processed}/${stats.total}] ` +
                        `Uploaded: ${stats.uploaded} | ` +
                        `Reused: ${stats.reused} | ` +
                        `Failed: ${stats.failed}`
                    );
                }
            }
        );

        console.log(JSON.stringify(result, null, 2));

        if (!result.success) {
            process.exitCode = 1;
        }
    } finally {
        if (db?.sequelize) {
            await db.sequelize.close();
        }
    }
}

main().catch(error => {
    console.error('Synchronization failed:', error.message);
    process.exitCode = 1;
});
