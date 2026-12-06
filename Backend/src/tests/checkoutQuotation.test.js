'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {requireQuotation,issueQuotation}=require('../services/checkoutQuotation');
test('quote binds buyer, delivery, promotion, method, SKU, quantity and price until expiry',()=>{
    process.env.CHECKOUT_QUOTE_SECRET=randomUUID();
    const line={item_id:'901',variant_id:'9007199254740993',quantity:2,original:15,discount:1,final:14,campaign:3};
    const terms={owner:'guest:8',district:1,area:2,method:'cash',shipping:5,total:32,promo:'OFF',promoDiscount:1,lines:[line]};
    const now=Date.now(), token=issueQuotation(terms,now);
    requireQuotation(token,terms,now+1000);
    for(const key of ['owner','district','area','method','shipping','total','promo','promoDiscount'])
        assert.throws(()=>requireQuotation(token,{...terms,[key]:'changed'},now),{code:'QUOTE_RECONFIRMATION_REQUIRED'});
    for(const key of Object.keys(line)) assert.throws(()=>requireQuotation(token,{...terms,lines:[{...line,[key]:'changed'}]},now));
    assert.throws(()=>requireQuotation(token,terms,now+900000));
});
