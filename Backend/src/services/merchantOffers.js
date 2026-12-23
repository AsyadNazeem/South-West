'use strict';

const {createHash}=require('node:crypto');
const {catalogId}=require('../utils/catalogId');
const {merchantText}=require('./merchantContent');
const {batteryDetails}=require('./merchantSpecialVariants');
const {normalizeMerchantTitle}=require('./merchantTitle');
const {
    isManagedCatalogueImageUrl
}=require('../utils/managedR2Image');

function validGtin(value) {
    if (typeof value !== 'string' || !/^(?:\d{8}|\d{12}|\d{13}|\d{14})$/.test(value) || /^0+$/.test(value)) return false;
    const digits=[...value].reverse().map(Number);
    return digits.reduce((sum,digit,i)=>sum+digit*(i%2?3:1),0)%10 === 0;
}

function reviewFields(input) {
    const gtin=input.gtin ?? null, mpn=input.mpn ?? null;
    if ((gtin!==null && !validGtin(gtin)) || (mpn!==null && (typeof mpn!=='string' || !mpn.trim() || mpn.length>70)) ||
        (!gtin && !mpn) || typeof input.evidence!=='string' || !input.evidence.trim() || input.evidence.length>500)
        throw new Error('Supply a verified GTIN or manufacturer part number and its evidence.');
    const dimensions={};
    for(const [key,value] of Object.entries(input.dimensions ?? {})) {
        if (!['color','size','material','pattern'].includes(key) || typeof value!=='string' || !value.trim() || value.length>100)
            throw new Error('Invalid verified variant dimension.');
        dimensions[key]=value.trim();
    }
    return {gtin,mpn:mpn?.trim() || null,evidence:input.evidence.trim(),dimensions};
}

function allowMissingIdentifiers() {
    return process.env.MERCHANT_ALLOW_MISSING_IDENTIFIERS === 'true';
}

function validPayload(payload) {
    const sku = /^sw-v-([1-9]\d{0,19})$/.exec(payload?.offerId);
    const a = payload?.productAttributes;
    if (!sku || payload.contentLanguage !== 'en' || payload.feedLabel !== 'LK' || !a) return false;
    const link = /^https:\/\/southwest\.lk\/product\/[a-z0-9]+(?:-[a-z0-9]+)*-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\?variant=([1-9]\d*)$/i.exec(a.link);
    const media = [a.imageLink, ...(Array.isArray(a.additionalImageLinks) ? a.additionalImageLinks : [])];
    return link?.[1] === sku[1] && media.length <= 11 && media.every(value => {
        if (isManagedCatalogueImageUrl(value)) return true;

        try {
            const url = new URL(value);
            return url.origin === 'https://api.southwest.lk' && !url.username && !url.password &&
                !url.hash && !url.search && url.pathname.startsWith('/uploads/') && url.pathname.length > 9;
        } catch { return false; }
    }) && typeof a.title === 'string' && a.title.trim().length > 0 && a.title.length <= 150 &&
        typeof a.description === 'string' && a.description.trim().length > 0 && a.description.length <= 5000 &&
        ['IN_STOCK', 'OUT_OF_STOCK'].includes(a.availability) && ['NEW', 'USED', 'REFURBISHED'].includes(a.condition) &&
        typeof a.price?.amountMicros === 'string' && /^[1-9]\d{0,18}$/.test(a.price.amountMicros) &&
        BigInt(a.price.amountMicros) <= 9223372036854775807n && a.price.currencyCode === 'LKR' &&
        (a.gtins === undefined || (Array.isArray(a.gtins) && a.gtins.length > 0 && a.gtins.every(validGtin))) &&
        (a.brand === undefined ||
            (typeof a.brand === 'string' &&
             Boolean(a.brand.trim()))) &&
        (a.mpn === undefined ||
            (typeof a.mpn === 'string' &&
             Boolean(a.mpn.trim()) &&
             a.mpn.length <= 70 &&
             Boolean(a.brand?.trim()))) &&
        a.identifierExists === undefined &&
        (a.itemGroupId === undefined ||
            (typeof a.itemGroupId === 'string' &&
             a.itemGroupId.length > 0 &&
             a.itemGroupId.length <= 50)) &&
        (a.variantOptions === undefined ||
            (Array.isArray(a.variantOptions) &&
             a.variantOptions.length > 0 &&
             a.variantOptions.every(option =>
                typeof option.name === 'string' &&
                Boolean(option.name.trim()) &&
                typeof option.value === 'string' &&
                Boolean(option.value.trim())
             ))) &&
        (allowMissingIdentifiers() ||
            Boolean(a.gtins?.length ||
                (a.brand?.trim() && a.mpn?.trim()))) &&
        Number.isFinite(a.shippingWeight?.value) && a.shippingWeight.value > 0 && ['kg','g'].includes(a.shippingWeight.unit);
}

function evaluate(row,policy) {
    const {item,variant,price,review,images}=row;

    // Confirmed third-party silicone cases must not claim
    // Apple as their manufacturer.
    const thirdPartyCase =
        ['200','201','202','203','204','205','206']
            .includes(String(item.id)) &&
        process.env.MERCHANT_AUTO_VARIANT_DIMENSIONS === 'true' &&
        /^Apple\s+iPhone\b.*\bSilicone\s+Case$/i.test(
            String(item.item_name || '').trim()
        ) &&
        String(row.brand || '').toLowerCase() === 'apple';

    const brand = thirdPartyCase ? null : row.brand;
    const reasons=[];
    const add=(code,classification)=>reasons.push({code,classification});
    if (!Number(item.is_active)) add('INACTIVE_PRODUCT','excluded');
    if (!Number(variant.is_active)) add('INACTIVE_VARIANT','excluded');
    if (!(Number.isFinite(price?.final_price) && price?.currency==='LKR' && price.final_price>0 && price.payment_method==='cash')) add('INVALID_PRICE','temporary');
    if (!images.length) add('MISSING_VALID_IMAGE','temporary');
    if (!variant.variant_sku?.trim() || !catalogId(variant.id) || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(item.slug) ||
        !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(item.public_id)) add('INVALID_VARIANT_URL','review');
    if (!allowMissingIdentifiers() &&
        !(review?.gtin && validGtin(review.gtin)) &&
        !(review?.mpn && brand)) {
        add('UNVERIFIED_IDENTIFIER','review');
    }
    const condition=String(item.condition || '').toUpperCase();
    if (!['NEW','USED','REFURBISHED'].includes(condition)) add('INVALID_CONDITION','review');
    const groupDimensions =
        row.verifiedGroup && Object.keys(review?.dimensions || {}).length
            ? review.dimensions
            : process.env.MERCHANT_AUTO_VARIANT_DIMENSIONS === 'true'
                ? row.inferredDimensions || null
                : null;

    const technicalOptions =
        process.env.MERCHANT_AUTO_VARIANT_DIMENSIONS === 'true' &&
        process.env.MERCHANT_TECHNICAL_VARIANT_OPTIONS === 'true' &&
        !groupDimensions &&
        Array.isArray(row.inferredVariantOptions) &&
        row.inferredVariantOptions.length > 0
            ? row.inferredVariantOptions
            : null;

    if (row.groupSize>1 && !groupDimensions && !technicalOptions) {
        add('UNSUPPORTED_VARIANT_GROUP','review');
    }
    if (!policy.shipping || !['g','kg'].includes(item.shipping_weight_unit) || !(Number(item.shipping_weight)>0)) add('SHIPPING_CONFIGURATION_MISSING','review');

    if (
        item.shipping_weight_verified !== true &&
        item.shipping_weight_verified !== 1
    ) {
        add('SHIPPING_WEIGHT_UNVERIFIED','review');
    }

    if (policy.confirmation.enabled && price?.original_price>policy.confirmation.threshold) add('STOCK_CONFIRMATION_REQUIRED','excluded');
    if (!policy.crawl) add('CRAWL_VALIDATION_REQUIRED','review');
    if (!policy.returns) add('RETURN_POLICY_REVIEW_REQUIRED','review');
    if (!merchantText(item.item_name,150) || !merchantText(item.description,5000)) add('MISSING_PRODUCT_CONTENT','review');
    const offerId='sw-v-'+variant.id;
    if (reasons.length) return {offerId,reasons};
    const attributes={title:normalizeMerchantTitle(
        merchantText(
            [item.item_name,row.groupSize>1?variant.variant_name:null]
                .filter(Boolean).join(' – '),150
        ),
        [brand,review?.mpn]
    ),
        description:merchantText(
            batteryDetails(item, variant)?.description
                || item.description,
            5000
        ),link:'https://southwest.lk/product/'+item.slug+'-'+item.public_id+'?variant='+variant.id,
        imageLink:images[0],additionalImageLinks:images.slice(1,11),availability:row.stock>0?'IN_STOCK':'OUT_OF_STOCK',
        price:{amountMicros:String(BigInt(Math.round(price.final_price*100))*10000n),currencyCode:'LKR'},condition,
        shippingWeight:{value:Number(item.shipping_weight),unit:item.shipping_weight_unit},
        ...(brand?{brand}:{}),
        ...(validGtin(review?.gtin)?{gtins:[review.gtin]}:{}),
        ...(brand && typeof review?.mpn === 'string' &&
            review.mpn.trim() && review.mpn.length <= 70
            ? {mpn:review.mpn.trim()} : {}),
        ...(row.groupSize>1 && (groupDimensions || technicalOptions)
            ? {
                itemGroupId:
                    !row.verifiedGroup && row.inferredGroupSuffix
                        ? 'sw-g-'+createHash('sha256')
                            .update(item.public_id+':'+row.inferredGroupSuffix)
                            .digest('hex').slice(0,40)
                        : 'sw-p-'+item.public_id,
                ...(groupDimensions || {}),
                ...(technicalOptions
                    ? {variantOptions:technicalOptions}
                    : {})
            }
            : {})};
    const payload={offerId,contentLanguage:'en',feedLabel:'LK',productAttributes:attributes};
    if (!validPayload(payload)) return {offerId,reasons:[{code:'INVALID_MERCHANT_PAYLOAD',classification:'review'}]};
    return {offerId,reasons,payload,hash:createHash('sha256').update(JSON.stringify(payload)).digest('hex')};
}
module.exports={validGtin,reviewFields,evaluate,validPayload};
