'use strict';

const { mediaFeedConfig, importMediaBaseline, updateMediaPolicy, mediaFeedStatus, publishMediaFeed } =
    require('../src/services/metaCatalogMediaFeed');

async function main([mode, sha, expected, ...extra]) {
    const config = mediaFeedConfig();
    if (mode === 'import-baseline' && sha && expected && !extra.length) return importMediaBaseline(config, sha, expected);
    if (mode === 'update-policy' && sha && expected && !extra.length) return updateMediaPolicy(config, sha, expected);
    if (mode === 'status' && !sha) return mediaFeedStatus(config);
    if (mode === 'rollback' && sha && expected && !extra.length) {
        return publishMediaFeed(config, { rollbackSha: sha, expectLiveSha: expected });
    }
    throw new Error('META_CATALOG_MEDIA_USAGE');
}

main(process.argv.slice(2)).then(result => console.log(JSON.stringify(result, null, 2))).catch(error => {
    const code = /^META_CATALOG_MEDIA_[A-Z_]+$/.test(error.message) || error.message === 'PUBLISHER_LOCK_UNAVAILABLE'
        ? error.message : 'META_CATALOG_MEDIA_OPERATION_FAILED';
    console.error(JSON.stringify({ event: 'meta_catalog_media_feed_failed', code }));
    process.exitCode = 1;
});
