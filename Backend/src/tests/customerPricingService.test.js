'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createCustomerPricingService } = require('../services/customerPricingService');
const Op = Object.fromEntries(['and','or','lte','gte'].map(k => [k, Symbol(k)]));
const now = new Date('2026-12-05T12:00:00Z');
const item = { id: '1', is_active: true };
const variant = { id: '9007199254740993', item_id: '1', is_active: true };
function setup({ selling = { id: '10', price: '8150.00' }, payment = null, campaigns = [], enabled = method => method === 'cash' } = {}) {
    const calls = [];
    const service = createCustomerPricingService({
        ItemPrice: { async findOne(query) { calls.push(['selling', query]); return selling; } },
        ItemPaymentPrice: { async findOne(query) { calls.push(['payment', query]); return payment; } },
        Op, methodEnabled: enabled,
        async getActiveCampaigns(time, tx) { calls.push(['campaigns', time, tx]); return campaigns; },
        campaignTargetsItem: c => c.eligible !== false,
        calculateDiscount: (c, base) => ({ discount_amount: Math.min(base, c.amount), discounted_price: Math.max(0, base - c.amount) })
    });
    return { calls, resolve: options => service.resolveVariantPrice({ item, variant, now, ...options }) };
}
test('cash fallback uses exact variant selling price, LKR, dates and transaction', async () => {
    const { resolve, calls } = setup(); const transaction = {};
    const result = await resolve({ paymentMethod: 'cod', transaction });
    assert.equal(result.final_price, 8150); assert.equal(result.price_source, 'variant_selling');
    assert.equal(result.payment_method, 'cash'); assert.equal(result.variant_id, variant.id);
    const query = calls[0][1]; assert.equal(query.where.variant_id, variant.id);
    assert.equal(query.where.item_id, item.id); assert.equal(query.where.currency, 'LKR');
    assert.equal(query.where.is_active, true); assert.equal(query.where.price_type, 'selling');
    assert.deepEqual(query.order, [['effective_from','DESC'],['id','DESC']]);
    assert.deepEqual(query.where[Op.and], [{ [Op.or]: [{effective_from:null},{effective_from:{[Op.lte]:now}}] }, { [Op.or]: [{effective_to:null},{effective_to:{[Op.gte]:now}}] }]);
    assert.equal(query.transaction, transaction);
    assert.deepEqual(calls[1][1], {where:{item_id:item.id,variant_id:variant.id,payment_method:'cash',currency:'LKR',is_active:true},order:[['id','DESC']],transaction});
    assert.deepEqual(calls[2], ['campaigns',now,transaction]);
});
test('exact cash price overrides selling price', async () => {
    const { resolve } = setup({payment:{id:'20',price:'8000.00'}});
    const result = await resolve(); assert.equal(result.final_price,8000); assert.equal(result.payment_price_id,'20');
});
test('disabled and unknown methods fail before queries', async () => {
    const { resolve,calls } = setup();
    for (const paymentMethod of ['card','koko','mintpay','unknown',null]) await assert.rejects(resolve({paymentMethod}),{code:'PAYMENT_DISABLED'});
    assert.equal(calls.length,0);
});
test('enabled prepaid method needs an exact price', async () => {
    const { resolve } = setup({enabled:()=>true}); await assert.rejects(resolve({paymentMethod:'card'}),{code:'INVALID_PAYMENT_PRICE'});
});
test('enabled prepaid uses exact method price', async () => {
    const { resolve } = setup({enabled:()=>true,payment:{id:20,price:'7250.00'}}); assert.equal((await resolve({paymentMethod:'card'})).final_price,7250);
});
test('foreign, inactive, missing and unsafe numeric variant IDs rejected', async () => {
    const { resolve,calls } = setup();
    for (const v of [null,{...variant,item_id:'2'},{...variant,is_active:false},{...variant,id:9007199254740992}]) await assert.rejects(resolve({variant:v}),{code:'INVALID_VARIANT'});
    await assert.rejects(resolve({item:{...item,is_active:false}}),{code:'INVALID_VARIANT'}); assert.equal(calls.length,0);
});
test('invalid selling prices fail closed', async () => {
    for (const selling of [null,...[0,-1,'NaN','1.001',true].map(price=>({price}))]) await assert.rejects(setup({selling}).resolve(),{code:'INVALID_SELLING_PRICE'});
});
test('invalid explicit payment price never falls back', async () => {
    for (const price of [0,-1,'NaN','1.001',true]) await assert.rejects(setup({payment:{price}}).resolve(),{code:'INVALID_PAYMENT_PRICE'});
});
test('largest eligible campaign wins with deterministic lowest ID tie', async () => {
    const campaigns = [{id:'10',amount:500},{id:'2',amount:500},{id:'1',amount:900,eligible:false},{id:'3',amount:100}];
    for (const list of [campaigns,[...campaigns].reverse()]) {
        const result = await setup({payment:{price:'8000'},campaigns:list}).resolve();
        assert.equal(result.final_price,7500); assert.equal(result.campaign.campaign_id,'2');
    }
});
test('full discount fails closed', async () => {
    await assert.rejects(setup({campaigns:[{id:'1',amount:9000}]}).resolve(),{code:'INVALID_FINAL_PRICE'});
});
test('provided active campaign snapshot avoids repeat queries', async () => {
    const { resolve,calls } = setup(); await resolve({campaigns:[]}); assert.equal(calls.length,2);
});
test('invalid timestamp rejected before queries', async () => {
    const { resolve,calls } = setup(); await assert.rejects(resolve({now:new Date('invalid')}),{code:'INVALID_PRICE_TIME'}); assert.equal(calls.length,0);
});

test('winning campaign preserves existing promo stacking permission', async () => {
    for (const [flag, expected] of [[true,true],[1,true],[false,false],[0,false],[undefined,false]]) {
        const result = await setup({campaigns:[{id:'1',amount:100,allow_promo_code:flag}]}).resolve();
        assert.equal(result.campaign.allow_promo_code, expected);
    }
});
