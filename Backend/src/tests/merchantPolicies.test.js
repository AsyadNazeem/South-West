'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');

const {
    policyApprovals,
    validReference
}=require('../services/merchantPolicies');

const approved={
    MERCHANT_SHIPPING_APPROVED:'true',
    MERCHANT_SHIPPING_POLICY_REFERENCE:'TEST-SHIPPING-001',
    MERCHANT_RETURNS_APPROVED:'true',
    MERCHANT_RETURN_POLICY_REFERENCE:'TEST-RETURN-001',
    MERCHANT_RETURN_POLICY_URL:'https://southwest.lk/returns'
};

test('shipping and returns default to unapproved',()=>{
    const result=policyApprovals({});

    assert.equal(result.shipping.approved,false);
    assert.equal(result.returns.approved,false);
});

test('approval flags alone are insufficient',()=>{
    const result=policyApprovals({
        MERCHANT_SHIPPING_APPROVED:'true',
        MERCHANT_RETURNS_APPROVED:'true'
    });

    assert.equal(result.shipping.approved,false);
    assert.equal(result.returns.approved,false);
});

test('explicit policy approval references are accepted',()=>{
    const result=policyApprovals(approved);

    assert.equal(result.shipping.approved,true);
    assert.equal(result.returns.approved,true);
});

test('unapproved shipping does not change return approval',()=>{
    const result=policyApprovals({
        ...approved,
        MERCHANT_SHIPPING_APPROVED:'false'
    });

    assert.equal(result.shipping.approved,false);
    assert.equal(result.returns.approved,true);
});

test('invalid references are rejected',()=>{
    for(const value of [
        null,'','  ','x','a/b','test reference',
        'test\nreference','a'.repeat(101)
    ]){
        assert.equal(validReference(value),false);
    }
});

test('unverified return policy URLs are rejected',()=>{
    for(const url of [
        'http://southwest.lk/returns',
        'https://example.com/returns',
        'https://southwest.lk/returns?test=1',
        ''
    ]){
        const result=policyApprovals({
            ...approved,
            MERCHANT_RETURN_POLICY_URL:url
        });

        assert.equal(result.returns.approved,false);
    }
});

test('approval references are not exposed in preview',()=>{
    const result=JSON.stringify(
        policyApprovals(approved)
    );

    assert.equal(
        result.includes('TEST-SHIPPING-001'),
        false
    );

    assert.equal(
        result.includes('TEST-RETURN-001'),
        false
    );
});
