'use strict';

const {createHash} = require('node:crypto');

const {
    isMerchantCatalogueR2Enabled,
    createCatalogueSynchronizer,
    resolveR2CatalogueImage
} = require('./catalogueR2Sync');

const {
    validPayload
} = require('./merchantOffers');

async function mapMerchantCatalogueImages(
    rows,
    {
        apply = false,
        enabled = isMerchantCatalogueR2Enabled(),
        synchronizer,
        resolveImage = resolveR2CatalogueImage,
        deadline = Date.now() + 60000
    } = {}
) {
    if (!enabled) return rows;

    const sync = apply
        ? synchronizer || createCatalogueSynchronizer()
        : null;

    const cache = new Map();

    async function resolve(source) {
        if (!cache.has(source)) {
            cache.set(source, Promise.resolve().then(
                async () => {
                    if (Date.now() >= deadline) {
                        throw new Error(
                            'CATALOGUE_SYNC_BUDGET_EXHAUSTED'
                        );
                    }

                    const result = apply
                        ? await sync.syncSource(source)
                        : await resolveImage(source);

                    return result.url;
                }
            ));
        }

        return cache.get(source);
    }

    const mapped = [];

    for (const row of rows) {
        if (!row.payload) {
            mapped.push(row);
            continue;
        }

        const attributes = row.payload.productAttributes;

        try {
            const primary = await resolve(
                attributes.imageLink
            );

            const additional = [];

            for (const source of
                attributes.additionalImageLinks || []
            ) {
                const url = await resolve(source);

                if (
                    url !== primary &&
                    !additional.includes(url)
                ) {
                    additional.push(url);
                }
            }

            const payload = {
                ...row.payload,
                productAttributes: {
                    ...attributes,
                    imageLink: primary,
                    additionalImageLinks:
                        additional.slice(0, 10)
                }
            };

            if (!validPayload(payload)) {
                throw new Error(
                    'Invalid mapped Merchant payload'
                );
            }

            mapped.push({
                ...row,
                payload,
                hash: createHash('sha256')
                    .update(JSON.stringify(payload))
                    .digest('hex')
            });

        } catch (error) {
            if (
                process.env.MERCHANT_AUTOMATION_ENABLED === 'true'
            ) {
                const {payload, hash, ...withheld} = row;

                mapped.push({
                    ...withheld,
                    reasons: [
                        ...row.reasons,
                        {
                            code: 'R2_IMAGE_RETRY_REQUIRED',
                            classification: 'temporary'
                        }
                    ]
                });
            } else {
                // Preserve existing behavior outside automation.
                mapped.push(row);
            }

            console.warn(
                '[Merchant catalogue] R2 image unavailable:',
                row.offerId
            );
        }
    }

    return mapped;
}

module.exports = {
    mapMerchantCatalogueImages
};
