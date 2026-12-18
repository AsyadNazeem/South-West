'use strict';
const {createHmac,timingSafeEqual} = require('node:crypto');
const lifetime = 15 * 60;

function signature(expiry, terms) {
    const secret = process.env.CHECKOUT_QUOTE_SECRET || process.env.CUSTOMER_JWT_SECRET;
    if (!secret) throw Object.assign(new Error('Checkout quotations are temporarily unavailable.'),{statusCode:503});
    const lines = terms.lines.map(row => [String(row.item_id),String(row.variant_id),row.quantity,
        row.original,row.discount,row.final,row.campaign == null ? null : String(row.campaign)])
        .sort((a,b)=>a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
    const payload = [terms.owner,terms.method,String(terms.district),String(terms.area),String(terms.address ?? ''),
        'LKR',terms.promo || null,terms.promoDiscount || 0,terms.shipping,terms.total,lines];
    if (terms.combos?.length) {
        const combos = [...terms.combos].sort((a, b) => a.key.localeCompare(b.key)).map(combo => ({
            id: combo.combo_id, key: combo.key, revision: combo.revision, quantity: combo.quantity,
            unitPrice: combo.unit_price, packaging: combo.packaging_weight.milligrams,
            weight: combo.shipment_weight_mg,
            components: combo.components.map(component => [
                component.component_id, component.variant_id, component.reference_price, component.unit_weight_mg
            ])
        }));
        payload.push(combos, terms.shipmentWeight);
    }
    return createHmac('sha256',secret).update(JSON.stringify(['checkout-quote-v1',expiry,payload])).digest('hex');
}
function issueQuotation(terms, now = Date.now()) {
    const expiry = Math.floor(now/1000)+lifetime;
    return expiry+'.'+signature(expiry,terms);
}
function requireQuotation(token,terms,now = Date.now()) {
    const match = typeof token === 'string' && /^(\d{10})\.([a-f0-9]{64})$/.exec(token);
    const seconds = Math.floor(now/1000);
    if (match && +match[1] > seconds && +match[1] <= seconds+lifetime &&
        timingSafeEqual(Buffer.from(match[2],'hex'),Buffer.from(signature(+match[1],terms),'hex'))) return;
    throw Object.assign(new Error('Review the updated quotation and confirm your order again.'),{statusCode:409,code:'QUOTE_RECONFIRMATION_REQUIRED'});
}

function guestLines(items) {
    return items.map(i=>({item_id:i.item_id,variant_id:i.variant_id,quantity:i.quantity,original:i.unit_price,
        discount:i.discount_amount,final:i.discounted_price,campaign:i.discount_campaign?.id}));
}
module.exports={issueQuotation,requireQuotation,guestLines};
