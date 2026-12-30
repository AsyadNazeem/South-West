'use strict';

const {createHash}=require('node:crypto');
const {
    parseWeight,
    billableKilograms
}=require('./shippingWeight');

function amount(value) {
    if (
        !['string','number'].includes(typeof value) ||
        !/^\d{1,10}(?:\.\d{1,2})?$/.test(String(value))
    ) return null;

    const cents=Math.round(Number(value)*100);

    return Number.isSafeInteger(cents) && cents>=0
        ? cents
        : null;
}

function weightKg(item) {
    const weight=parseWeight(
        item?.shipping_weight,
        item?.shipping_weight_unit
    );

    return weight ? weight.milligrams / 1000000 : null;
}

function shippingSnapshot(rows) {
    const districts=new Set();
    const areas=new Set();
    const normalized=[];
    const issues=[];

    if (!Array.isArray(rows) || !rows.length) {
        return {
            valid:false,
            fingerprint:null,
            districtCount:0,
            areaCount:0,
            rates:[],
            issues:['NO_ACTIVE_DELIVERY_COVERAGE']
        };
    }

    for (const row of rows) {
        const district=String(row.district_id ?? '');
        const area=String(row.area_id ?? '');

        if (!/^[1-9]\d*$/.test(district)) {
            issues.push('INVALID_DISTRICT_ID');
            continue;
        }

        districts.add(district);

        if (!/^[1-9]\d*$/.test(area)) {
            issues.push('DISTRICT_WITHOUT_ACTIVE_AREA');
            continue;
        }

        if (areas.has(area)) {
            issues.push('DUPLICATE_DELIVERY_AREA');
            continue;
        }

        areas.add(area);

        const first=amount(row.first_kg_charge);
        const additional=amount(row.additional_kg_charge);

        if (first===null || additional===null) {
            issues.push('INVALID_DELIVERY_RATE');
            continue;
        }

        normalized.push({
            district,
            districtName:String(row.district_name ?? ''),
            area,
            areaName:String(row.area_name ?? ''),
            first,
            additional
        });
    }

    normalized.sort((a,b)=>
        a.area<b.area ? -1 : a.area>b.area ? 1 : 0
    );

    const fingerprint=createHash('sha256')
        .update(JSON.stringify(normalized))
        .digest('hex');

    const uniqueRates=new Map();

    for (const rate of normalized) {
        uniqueRates.set(
            `${rate.first}:${rate.additional}`,
            {
                first:rate.first,
                additional:rate.additional
            }
        );
    }

    return {
        valid:issues.length===0 && normalized.length>0,
        fingerprint,
        districtCount:districts.size,
        areaCount:areas.size,
        rates:[...uniqueRates.values()],
        issues:[...new Set(issues)]
    };
}

function shippingCoverage(item,snapshot,env=process.env) {
    const parsedWeight=parseWeight(
        item?.shipping_weight,
        item?.shipping_weight_unit
    );

    const kg=parsedWeight
        ? parsedWeight.milligrams / 1000000
        : null;

    const maximumKg=Number(
        env.MERCHANT_SHIPPING_MAX_KG
    );

    const reasons=[...snapshot.issues];

    const billableKg=kg===null
        ? null
        : billableKilograms(parsedWeight.milligrams);

    let minimum=null;
    let maximum=null;

    if (
        billableKg!==null &&
        Number.isSafeInteger(billableKg) &&
        snapshot.valid
    ) {
        for (const rate of snapshot.rates) {
            const charge=rate.first+
                (billableKg-1)*rate.additional;

            if (!Number.isSafeInteger(charge)) {
                reasons.push('DELIVERY_CHARGE_OVERFLOW');
                minimum=null;
                maximum=null;
                break;
            }

            minimum=minimum===null
                ? charge
                : Math.min(minimum,charge);

            maximum=maximum===null
                ? charge
                : Math.max(maximum,charge);
        }
    }

    if (kg===null || !Number.isSafeInteger(billableKg)) {
        reasons.push('INVALID_SHIPPING_WEIGHT');
    }

    if (
        !Number.isFinite(maximumKg) ||
        maximumKg<=0
    ) {
        reasons.push('SHIPPING_WEIGHT_LIMIT_NOT_APPROVED');
    } else if (kg!==null && kg>maximumKg) {
        reasons.push('SHIPPING_WEIGHT_OUTSIDE_APPROVED_RANGE');
    }

    if (env.MERCHANT_SHIPPING_APPROVED!=='true') {
        reasons.push('SHIPPING_POLICY_NOT_APPROVED');
    }

    if (
        !snapshot.fingerprint ||
        env.MERCHANT_SHIPPING_RATE_FINGERPRINT !== snapshot.fingerprint
    ) {
        reasons.push('SHIPPING_CONFIGURATION_NOT_VERIFIED');
    }

    return {
        approved:snapshot.valid &&
            reasons.length===0 &&
            maximum!==null,
        currency:'LKR',
        weight_kg:kg,
        billable_kg:billableKg,
        minimum_cod_charge:minimum===null
            ? null : minimum/100,
        maximum_cod_charge:maximum===null
            ? null : maximum/100,
        district_count:snapshot.districtCount,
        area_count:snapshot.areaCount,
        rate_fingerprint:snapshot.fingerprint,
        reasons:[...new Set(reasons)]
    };
}

module.exports={
    shippingSnapshot,
    shippingCoverage,
    weightKg
};
