'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {validGtin,reviewFields,evaluate}=require('../services/merchantOffers');
const {configuration,client}=require('../services/merchantApi');
const cfg=configuration({MERCHANT_SYNC_ENABLED:'true',MERCHANT_SYNC_DRY_RUN:'false'});
const row={item:{id:1,public_id:'00000000-0000-0000-0000-000000000001',slug:'lamp',item_name:'Lamp',description:'Desk lamp',condition:'new',
    shipping_weight:150,shipping_weight_unit:'g',shipping_weight_verified:true,is_active:true},variant:{id:'9007199254740993',variant_sku:'REAL-SKU',is_active:true},
    price:{currency:'LKR',payment_method:'cash',original_price:1000,final_price:899.99},review:{gtin:'012345678905'},stock:0,brand:'Example',
    images:['https://api.southwest.lk/uploads/lamp.png'],groupSize:1};
const policy={shipping:true,crawl:true,returns:true,confirmation:{enabled:true,threshold:50000}};
test('review retains valid leading zeros and refuses missing provenance or invented dimensions',()=>{
    assert.ok(validGtin('012345678905'));
    for (const v of [12345678905,'012345678906','00000000','123']) assert.equal(validGtin(v),false);
    assert.throws(()=>reviewFields({gtin:row.review.gtin}));
    assert.throws(()=>reviewFields({mpn:'ABC',evidence:'packaging',dimensions:{watts:'10'}}));
});
test('each offer uses the exact variant URL, checked COD micros and truthful out-of-stock status',()=>{
    const {payload,hash}=evaluate(row,policy);
    assert.equal(payload.productAttributes.price.amountMicros,'899990000');
    assert.equal(payload.productAttributes.availability,'OUT_OF_STOCK');
    assert.match(payload.productAttributes.link,/variant=9007199254740993$/);
    assert.deepEqual(payload.productAttributes.gtins,['012345678905']);
    assert.equal(hash,evaluate(row,policy).hash);
    const blocked=evaluate({...row,review:null,groupSize:2},{...policy,shipping:false,crawl:false,confirmation:{enabled:true,threshold:800}});
    assert.equal(blocked.payload,undefined);
    assert.deepEqual(blocked.reasons.map(r=>r.code).sort(),['CRAWL_VALIDATION_REQUIRED','SHIPPING_CONFIGURATION_MISSING',
        'STOCK_CONFIRMATION_REQUIRED','UNSUPPORTED_VARIANT_GROUP','UNVERIFIED_IDENTIFIER']);
});
test('Merchant writes disabled by default and account/source pinning excludes the automatic source',async()=>{
    assert.throws(()=>configuration({MERCHANT_DATA_SOURCE_ID:'10800595329'}));
    const api=client({config:configuration({}),transport(){assert.fail('No network call expected');}});
    await assert.rejects(api.insert({}),/DISABLED/);
});
test('Merchant REST client checks source, retries throttling and server errors and returns processing issue codes',async()=>{
    const payload=evaluate(row,policy).payload, calls=[];
    let responses=[{name:cfg.account},{name:cfg.source,input:'API',primaryProductDataSource:{countries:['LK']}},429,503,payload,
        {offerId:payload.offerId,dataSource:cfg.source,productStatus:{itemLevelIssues:[{code:'pending_review'}]}}];
    const api=client({config:cfg,auth:{getAccessToken:async()=>'test-only'},pause:async()=>{},
        transport:async(url,options)=>{calls.push([url,options]);const v=responses.shift();return typeof v==='number'?new Response(null,{status:v}):Response.json(v);}});
    await api.check();await api.insert(payload);
    assert.deepEqual(await api.issues(payload.offerId),['pending_review']);
    assert.equal(calls.filter(([,o])=>o.method==='POST').length,3);
    assert.equal(new Set(calls.filter(([,o])=>o.method==='POST').map(([,o])=>o.body)).size,1);
});
test('Merchant authentication, invalid source, permanent errors and retry exhaustion are distinct',async()=>{
    await assert.rejects(client({config:cfg,auth:{getAccessToken:async()=>{throw Error('private')}}}).check(),/^Error: MERCHANT_AUTH_FAILED$/);
    for(const [status,count] of [[400,1],[401,1],[429,4],[503,4]]) {
        let calls=0;
        const api=client({config:cfg,pause:async()=>{},auth:{getAccessToken:async()=>'test'},transport:async()=>{calls++;return new Response(null,{status})}});
        await assert.rejects(api.check(),new RegExp('HTTP_'+status));assert.equal(calls,count);
    }
    await assert.rejects(client({config:cfg,auth:{getAccessToken:async()=>'test'},transport:async()=>Response.json({name:'other'})}).check(),/SOURCE_MISMATCH/);
});

test('malformed prices, landing identities and unsafe images fail before authentication',async()=>{
    const api=client({config:cfg,auth:{getAccessToken(){assert.fail('unexpected authentication');}}});
    for (const change of [{price:{amountMicros:'0',currencyCode:'LKR'}},{link:'https://southwest.lk/'},{imageLink:'https://elsewhere.test/image'}]) {
        const payload=evaluate(row,policy).payload;
        Object.assign(payload.productAttributes,change);
        await assert.rejects(api.insert(payload),/MERCHANT_INVALID_PAYLOAD/);
    }
});


test('unverified shipping weights cannot produce a Merchant submission payload',()=>{
    const approved=evaluate(row,policy,cfg);

    assert.ok(approved.payload);

    for(const verified of [false,0,null,undefined,'false']){
        const result=evaluate({
            ...row,
            item:{
                ...row.item,
                shipping_weight_verified:verified
            }
        },policy,cfg);

        assert.equal(
            Boolean(result.payload),
            false,
            `Unexpected eligibility for ${String(verified)}`
        );

        assert.ok(
            JSON.stringify(result.reasons).includes(
                'SHIPPING_WEIGHT_UNVERIFIED'
            )
        );
    }
});

test('explicitly verified gram and kilogram weights remain eligible',()=>{
    for(const [weight,unit] of [
        [500,'g'],
        [0.5,'kg']
    ]){
        const result=evaluate({
            ...row,
            item:{
                ...row.item,
                shipping_weight:weight,
                shipping_weight_unit:unit,
                shipping_weight_verified:true
            }
        },policy,cfg);

        assert.ok(result.payload);

        assert.deepEqual(
            result.payload.productAttributes.shippingWeight,
            {value:weight,unit}
        );
    }
});
