'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');

const {
    shippingSnapshot,
    shippingCoverage,
    weightKg
}=require('../services/merchantShipping');

const rows=[
    {
        district_id:1,
        district_name:'Colombo',
        area_id:1,
        area_name:'Area A',
        first_kg_charge:'350.00',
        additional_kg_charge:'100.00'
    },
    {
        district_id:2,
        district_name:'Ampara',
        area_id:2,
        area_name:'Area B',
        first_kg_charge:'500.00',
        additional_kg_charge:'100.00'
    }
];

const product={
    shipping_weight:'0.900',
    shipping_weight_unit:'kg'
};

const snapshot=shippingSnapshot(rows);

const approved={
    MERCHANT_SHIPPING_APPROVED:'true',
    MERCHANT_SHIPPING_MAX_KG:'5',
    MERCHANT_SHIPPING_RATE_FINGERPRINT:snapshot.fingerprint
};

test('delivery fingerprint is independent of row order',()=>{
    assert.equal(
        shippingSnapshot([...rows].reverse()).fingerprint,
        snapshot.fingerprint
    );
});

test('approved delivery coverage uses actual COD rates',()=>{
    const result=shippingCoverage(product,snapshot,approved);

    assert.equal(result.approved,true);
    assert.equal(result.minimum_cod_charge,350);
    assert.equal(result.maximum_cod_charge,500);
    assert.equal(result.billable_kg,1);
});

test('gram weights convert correctly',()=>{
    assert.equal(weightKg({
        shipping_weight:900,
        shipping_weight_unit:'g'
    }),0.9);
});

test('each started kilogram is charged',()=>{
    const result=shippingCoverage({
        shipping_weight:2.4,
        shipping_weight_unit:'kg'
    },snapshot,approved);

    assert.equal(result.billable_kg,3);
    assert.equal(result.minimum_cod_charge,550);
    assert.equal(result.maximum_cod_charge,700);
});

test('missing approval withholds offer',()=>{
    assert.equal(
        shippingCoverage(product,snapshot,{}).approved,
        false
    );
});

test('changed delivery charges invalidate approval',()=>{
    const updated=shippingSnapshot([
        {...rows[0],first_kg_charge:'400.00'},
        rows[1]
    ]);

    assert.equal(
        shippingCoverage(product,updated,approved).approved,
        false
    );
});

test('coverage changes invalidate previous approval',()=>{
    assert.equal(
        shippingCoverage(
            product,
            shippingSnapshot([rows[0]]),
            approved
        ).approved,
        false
    );
});

test('district without an active area fails closed',()=>{
    const invalid=shippingSnapshot([
        rows[0],
        {...rows[1],area_id:null}
    ]);

    assert.equal(invalid.valid,false);
});

test('invalid rates never become free shipping',()=>{
    for (const value of [null,-1,'',NaN,Infinity,'100.001']) {
        assert.equal(
            shippingSnapshot([
                {...rows[0],first_kg_charge:value}
            ]).valid,
            false
        );
    }
});

test('duplicate delivery areas fail closed',()=>{
    assert.equal(
        shippingSnapshot([rows[0],rows[0]]).valid,
        false
    );
});

test('missing and invalid weights are rejected',()=>{
    for (const value of [null,0,-1,'',Infinity,true]) {
        assert.equal(weightKg({
            shipping_weight:value,
            shipping_weight_unit:'kg'
        }),null);
    }

    assert.equal(weightKg({
        shipping_weight:1,
        shipping_weight_unit:'lb'
    }),null);
});

test('products exceeding approved weight range are withheld',()=>{
    const result=shippingCoverage({
        shipping_weight:5.1,
        shipping_weight_unit:'kg'
    },snapshot,approved);

    assert.equal(result.approved,false);

    assert.ok(result.reasons.includes(
        'SHIPPING_WEIGHT_OUTSIDE_APPROVED_RANGE'
    ));
});

test('empty delivery configuration fails closed',()=>{
    assert.equal(
        shippingCoverage(
            product,shippingSnapshot([]),approved
        ).approved,
        false
    );
});

test('global approval without fingerprint is insufficient',()=>{
    const result=shippingCoverage(product,snapshot,{
        MERCHANT_SHIPPING_APPROVED:'true',
        MERCHANT_SHIPPING_MAX_KG:'5'
    });

    assert.equal(result.approved,false);
});
