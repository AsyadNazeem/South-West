'use strict';

const {
    requiresStagingProtection
} = require('../config/stagingEnvironment');

const {GoogleAuth}=require('google-auth-library');
const {validPayload}=require('./merchantOffers');
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function configuration(env=process.env) {
    const account=env.MERCHANT_ACCOUNT_ID || '5910859498', source=env.MERCHANT_DATA_SOURCE_ID || '10801648117';
    if (account!=='5910859498' || source!=='10801648117' || (env.MERCHANT_TARGET_COUNTRY || 'LK')!=='LK' ||
        (env.MERCHANT_FEED_LABEL || 'LK')!=='LK' || (env.MERCHANT_CONTENT_LANGUAGE || 'en')!=='en' ||
        (env.MERCHANT_CURRENCY || 'LKR')!=='LKR') throw new Error('Unreviewed Merchant account, source or market');
    return {account:'accounts/'+account,source:'accounts/'+account+'/dataSources/'+source,
        enabled:env.MERCHANT_SYNC_ENABLED==='true',dryRun:env.MERCHANT_SYNC_DRY_RUN!=='false'};
}

function client({config=configuration(),transport=fetch,pause=sleep,auth=new GoogleAuth({scopes:['https://www.googleapis.com/auth/content']})}={}) {
    async function request(path,payload,{signal}={}) {
        signal?.throwIfAborted();
        if (requiresStagingProtection()) {
            throw new Error('STAGING_MERCHANT_REQUEST_BLOCKED');
        }

        for (let attempt=0;attempt<4;attempt++) {
            signal?.throwIfAborted();
            let token;
            try {token=await auth.getAccessToken();} catch {throw new Error('MERCHANT_AUTH_FAILED');}
            signal?.throwIfAborted();
            if (!token) throw new Error('MERCHANT_AUTH_FAILED');
            let response;
            try {
                response=await transport('https://merchantapi.googleapis.com/'+path,{method:payload?'POST':'GET',redirect:'error',
                    signal:signal
                        ? AbortSignal.any([signal,AbortSignal.timeout(12000)])
                        : AbortSignal.timeout(12000),headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
                    ...(payload?{body:JSON.stringify(payload)}:{})});
            } catch { /* Retry bounded transport failures without logging request headers. */ }
            signal?.throwIfAborted();
            if (response?.ok) return response.json();
            const status=response?.status || 0;
            if (attempt===3 || (status!==0 && status!==429 && status!==408 && status<500))
                throw new Error('MERCHANT_HTTP_'+status);
            const retryAfter=Number(response?.headers?.get('retry-after'))*1000;
            if (retryAfter>15000) throw new Error('MERCHANT_RETRY_LATER');
            await pause(Math.max(retryAfter || 0,250*(2**attempt)+Math.random()*250));
        }
    }
    async function check() {
        const account=await request('accounts/v1/'+config.account);
        const source=await request('datasources/v1/'+config.source);
        const primary=source.primaryProductDataSource;
        if (account.name!==config.account || source.name!==config.source || source.input!=='API' || !primary ||
            (primary.feedLabel && primary.feedLabel!=='LK') || (primary.contentLanguage && primary.contentLanguage!=='en') ||
            !primary.countries?.includes('LK')) throw new Error('MERCHANT_SOURCE_MISMATCH');
        return {account:account.name,source:source.name};
    }
    async function listProducts({
        signal = AbortSignal.timeout(25000)
    } = {}) {
        const products = [];
        const tokens = new Set();
        let pageToken = '';

        for (let page = 0; page < 50; page++) {
            const params = new URLSearchParams({
                pageSize: '250'
            });

            if (pageToken) {
                params.set('pageToken', pageToken);
            }

            const data = await request(
                'products/v1/' + config.account +
                '/products?' + params.toString(),
                undefined,
                {signal}
            );

            if (!data || typeof data !== 'object' ||
                (data.products !== undefined &&
                 !Array.isArray(data.products))) {
                throw new Error('MERCHANT_INVALID_DIAGNOSTICS');
            }

            for (const product of data.products || []) {
                if (
                    product?.dataSource === config.source &&
                    product.contentLanguage === 'en' &&
                    product.feedLabel === 'LK' &&
                    /^sw-v-[1-9][0-9]{0,19}$/.test(product.offerId)
                ) {
                    products.push(product);
                }
            }

            signal.throwIfAborted();
            if (!data.nextPageToken) return products;

            if (typeof data.nextPageToken !== 'string' ||
                tokens.has(data.nextPageToken)) {
                throw new Error('MERCHANT_INVALID_PAGE_TOKEN');
            }

            pageToken = data.nextPageToken;
            tokens.add(pageToken);
        }

        throw new Error('MERCHANT_DIAGNOSTICS_PAGE_LIMIT');
    }

    return {check,listProducts,async insert(payload) {
        if (!config.enabled || config.dryRun) throw new Error('MERCHANT_WRITES_DISABLED');
        if (!validPayload(payload)) throw new Error('MERCHANT_INVALID_PAYLOAD');
        const result=await request('products/v1/'+config.account+'/productInputs:insert?dataSource='+encodeURIComponent(config.source),payload);
        if (result.offerId!==payload.offerId || result.contentLanguage!=='en' || result.feedLabel!=='LK') throw new Error('MERCHANT_RESPONSE_MISMATCH');
    },async issues(offerId) {
        if (!/^sw-v-[1-9]\d*$/.test(offerId)) throw new Error('Invalid offer identity');
        const product=await request('products/v1/'+config.account+'/products/en~LK~'+offerId);
        if (product.offerId!==offerId || product.dataSource!==config.source) throw new Error('MERCHANT_SOURCE_MISMATCH');
        return (product.productStatus?.itemLevelIssues || []).map(i=>String(i.code).slice(0,120));
    }};
}
module.exports={configuration,client};
