'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');

const modelsPath=require.resolve('../models');

require.cache[modelsPath]={
    id:modelsPath,
    filename:modelsPath,
    loaded:true,
    exports:{
        PrepaidDeliverySetting:{
            findByPk:async()=>({
                colombo_first_kg_charge:450,
                outside_colombo_first_kg_charge:550,
                additional_kg_charge:100
            })
        }
    }
};

const {
    calculateDeliveryCharge
}=require('../services/prepaidDeliveryPricingService');

const {
    parseWeight,
    addLineWeight
}=require('../services/shippingWeight');

function shipmentWeight(lines){
    return lines.reduce(
        (total,[weight,unit,quantity])=>
            addLineWeight(
                total,
                parseWeight(weight,unit).milligrams,
                quantity
            ),
        0
    );
}

const area={
    first_kg_charge:350,
    additional_kg_charge:100
};

const cases=[
    ['500 g',[[500,'g',1]],1,350],
    ['two 500 g products',[[500,'g',2]],1,350],
    ['three 500 g products',[[500,'g',3]],2,450],
    ['mixed units exactly 1 kg',[[0.9,'kg',1],[100,'g',1]],1,350],
    ['ten decimal kg products',[[0.1,'kg',10]],1,350],
    ['mixed units exactly 2 kg',[[500,'g',1],[1.5,'kg',1]],2,450],
    ['one gram above 1 kg',[[1,'kg',1],[1,'g',1]],2,450],
    ['one milligram above 1 kg',[[1,'kg',1],[0.001,'g',1]],2,450],
    ['two 1.2 kg products',[[1.2,'kg',2]],3,550]
];

for(const [label,lines,billable,charge] of cases){
    test(`actual COD delivery pricing: ${label}`,async()=>{
        const result=await calculateDeliveryCharge({
            paymentMethod:'cash',
            area,
            totalWeightMilligrams:shipmentWeight(lines)
        });

        assert.equal(result.billableKg,billable);
        assert.equal(result.deliveryCharge,charge);
    });
}

test('configured area rates remain authoritative',async()=>{
    const result=await calculateDeliveryCharge({
        paymentMethod:'cash',
        area:{
            first_kg_charge:425,
            additional_kg_charge:125
        },
        totalWeightMilligrams:2400000
    });

    assert.equal(result.deliveryCharge,675);
});

test('prepaid delivery preserves Colombo and outside rates',async()=>{
    for(const method of ['card','koko','mintpay']){
        for(const [district,expected] of [
            ['Colombo',550],
            ['Ampara',650]
        ]){
            const result=await calculateDeliveryCharge({
                paymentMethod:method,
                district:{district_name:district},
                totalWeightMilligrams:1500000
            });

            assert.equal(result.deliveryCharge,expected);
        }
    }
});

test('legacy kilogram pricing callers remain compatible',async()=>{
    const result=await calculateDeliveryCharge({
        paymentMethod:'cash',
        area,
        totalWeightKg:2.4
    });

    assert.equal(result.deliveryCharge,550);
});

test('invalid exact shipment weights are rejected',async()=>{
    for(const value of [-1,1.5,NaN,Infinity,'500000']){
        await assert.rejects(
            calculateDeliveryCharge({
                paymentMethod:'cash',
                area,
                totalWeightMilligrams:value
            })
        );
    }
});
