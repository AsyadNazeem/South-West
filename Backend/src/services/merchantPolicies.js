'use strict';

function validReference(value) {
    return typeof value==='string' &&
        value.trim()===value &&
        /^[a-zA-Z0-9][a-zA-Z0-9._:-]{2,99}$/.test(value);
}

function policyApprovals(env=process.env) {
    const shippingReasons=[];
    const returnReasons=[];

    if(env.MERCHANT_SHIPPING_APPROVED!=='true') {
        shippingReasons.push(
            'SHIPPING_POLICY_NOT_APPROVED'
        );
    }

    if(!validReference(
        env.MERCHANT_SHIPPING_POLICY_REFERENCE
    )) {
        shippingReasons.push(
            'SHIPPING_APPROVAL_REFERENCE_MISSING'
        );
    }

    if(env.MERCHANT_RETURNS_APPROVED!=='true') {
        returnReasons.push(
            'RETURN_POLICY_NOT_APPROVED'
        );
    }

    if(!validReference(
        env.MERCHANT_RETURN_POLICY_REFERENCE
    )) {
        returnReasons.push(
            'RETURN_APPROVAL_REFERENCE_MISSING'
        );
    }

    if(
        env.MERCHANT_RETURN_POLICY_URL !==
        'https://southwest.lk/returns'
    ) {
        returnReasons.push(
            'RETURN_POLICY_URL_NOT_VERIFIED'
        );
    }

    return {
        shipping:{
            approved:shippingReasons.length===0,
            reasons:shippingReasons
        },
        returns:{
            approved:returnReasons.length===0,
            policy_url:'https://southwest.lk/returns',
            reasons:returnReasons
        }
    };
}

module.exports={policyApprovals,validReference};
