'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    merchantText,
    reconciliationReport
} = require('../services/merchantContent');

test('catalog HTML becomes clean Merchant text', () => {
    assert.equal(
        merchantText('<p>USB &amp; HDMI</p><ul><li>128GB</li></ul>',5000),
        'USB & HDMI 128GB'
    );
});

test('script and style content is excluded', () => {
    assert.equal(
        merchantText('<script>bad()</script><style>bad</style><p>Product</p>',5000),
        'Product'
    );
});

test('technical entities retain their meaning', () => {
    assert.equal(
        merchantText('10 &times; 20 mm &bull; 90&deg;',5000),
        '10 \u00d7 20 mm \u2022 90\u00b0'
    );
});

test('empty and malformed descriptions are handled safely', () => {
    assert.equal(merchantText(null,5000),'');
    assert.equal(merchantText('<p></p>',5000),'');
    assert.equal(merchantText('A&#0;B',5000),'A B');
});

test('description limits preserve complete Unicode characters', () => {
    assert.equal(Array.from(merchantText('abc'.repeat(2000),5000)).length,5000);
    assert.equal(merchantText('A\u{1f600}B',2),'A\u{1f600}');
});

test('previously submitted ineligible offers require manual review', () => {
    const result = reconciliationReport([
        {
            offerId:'sw-v-1',
            reasons:[{code:'INVALID_PRICE'}]
        }
    ],[
        {
            offer_id:'sw-v-1',
            result:'submitted',
            submitted_at:'2026-12-05'
        }
    ]);

    assert.equal(result.reviewRequired,1);
    assert.equal(result.automaticDeletion,false);
    assert.deepEqual(result.offers[0].exclusions,['INVALID_PRICE']);
});

test('failed updates do not hide previously submitted offers', () => {
    const result = reconciliationReport([],[
        {
            offer_id:'sw-v-2',
            result:'failed',
            submitted_at:'2026-12-05'
        }
    ]);

    assert.equal(result.reviewRequired,1);
    assert.equal(result.offers[0].reason,'PREVIOUS_OFFER_NOT_IN_CATALOG');
});

test('never-submitted offers do not require remote reconciliation', () => {
    const result = reconciliationReport([],[
        {
            offer_id:'sw-v-3',
            result:'failed',
            submitted_at:null
        }
    ]);

    assert.equal(result.reviewRequired,0);
});

test('eligible existing offers are not flagged for removal', () => {
    const result = reconciliationReport([
        {
            offerId:'sw-v-4',
            payload:{offerId:'sw-v-4'},
            reasons:[]
        }
    ],[
        {
            offer_id:'sw-v-4',
            submitted_at:'2026-12-05'
        }
    ]);

    assert.equal(result.reviewRequired,0);
});

test('duplicate catalog identities fail closed', () => {
    assert.throws(() => reconciliationReport([
        {offerId:'sw-v-1'},
        {offerId:'sw-v-1'}
    ],[]),/Duplicate/);
});


const {
    reviewDetails
} = require('../services/merchantContent');

function reviewFixture() {
    return {
        item:{
            id:1,
            item_name:'<p>USB Cable</p>',
            item_code:'SW-000001',
            is_active:true,
            condition:'new',
            shipping_weight:'0.500',
            shipping_weight_unit:'kg'
        },
        variant:{
            id:'9007199254740993',
            variant_sku:'SWV-TEST',
            variant_name:'USB Type-C',
            is_active:true
        },
        brand:'Example',
        stock:5,
        images:['https://api.southwest.lk/uploads/test.webp'],
        price:{
            final_price:1500,
            currency:'LKR',
            payment_method:'cash'
        }
    };
}

test('review queue preserves exact SKU identity and COD price',()=>{
    const result=reviewDetails(reviewFixture());

    assert.equal(result.variant_id,'9007199254740993');
    assert.equal(result.product_name,'USB Cable');
    assert.equal(result.sku,'SWV-TEST');
    assert.equal(result.cod_price,1500);
    assert.equal(result.available_quantity,5);
});

test('internal SKU is never inferred as a verified MPN',()=>{
    const result=reviewDetails(reviewFixture());

    assert.equal(result.verified_identifiers.gtin,null);
    assert.equal(result.verified_identifiers.mpn,null);
    assert.equal(result.identifier_review_present,false);
});

test('verified identifiers preserve leading zeros',()=>{
    const row=reviewFixture();

    row.review={
        gtin:'012345678905',
        mpn:'Manufacturer-001',
        dimensions:{color:'Black'}
    };

    const result=reviewDetails(row);

    assert.equal(
        result.verified_identifiers.gtin,
        '012345678905'
    );

    assert.equal(
        result.verified_identifiers.mpn,
        'Manufacturer-001'
    );

    assert.deepEqual(
        result.verified_dimensions,
        {color:'Black'}
    );
});

test('invalid or unavailable COD prices are not displayed as zero',()=>{
    const row=reviewFixture();

    for(const value of [0,-1,null,NaN,Infinity]){
        row.price.final_price=value;

        assert.equal(
            reviewDetails(row).cod_price,
            null
        );
    }

    row.price=null;

    assert.equal(
        reviewDetails(row).cod_price,
        null
    );
});

test('non-COD and foreign currency prices are excluded',()=>{
    const row=reviewFixture();

    row.price.payment_method='card';

    assert.equal(
        reviewDetails(row).cod_price,
        null
    );

    row.price.payment_method='cash';
    row.price.currency='USD';

    assert.equal(
        reviewDetails(row).cod_price,
        null
    );
});

test('zero stock remains distinct from unknown stock',()=>{
    const row=reviewFixture();

    row.stock=0;

    assert.equal(
        reviewDetails(row).available_quantity,
        0
    );

    row.stock=undefined;

    assert.equal(
        reviewDetails(row).available_quantity,
        null
    );
});
