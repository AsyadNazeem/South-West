'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');

const {
    parseWeight,
    addLineWeight,
    billableKilograms
}=require('../services/shippingWeight');

test('500 grams equals 0.5 kilograms',()=>{
    assert.equal(
        parseWeight(500,'g').milligrams,
        parseWeight('0.5','kg').milligrams
    );
});

test('decimal kilograms preserve exact milligrams',()=>{
    assert.equal(
        parseWeight('0.005','kg').milligrams,
        5000
    );

    assert.equal(
        parseWeight('2.750','kg').milligrams,
        2750000
    );
});

test('units are normalized',()=>{
    assert.equal(parseWeight('500',' G ').unit,'g');
});

test('unsupported and invalid weights are rejected',()=>{
    for(const [value,unit] of [
        [0,'kg'],
        [-1,'kg'],
        [null,'kg'],
        ['','kg'],
        ['abc','g'],
        [Infinity,'kg'],
        [true,'g'],
        ['1.0001','kg'],
        ['10000000','kg'],
        [100,'lb']
    ]){
        assert.equal(parseWeight(value,unit),null);
    }
});

test('two 500 gram items are charged as one kilogram',()=>{
    const mg=parseWeight(500,'g').milligrams;

    const total=addLineWeight(0,mg,2);

    assert.equal(total,1000000);
    assert.equal(billableKilograms(total),1);
});

test('three 500 gram items require two kilograms',()=>{
    const mg=parseWeight(500,'g').milligrams;

    assert.equal(
        billableKilograms(addLineWeight(0,mg,3)),
        2
    );
});

test('mixed units aggregate before rounding',()=>{
    let total=0;

    total=addLineWeight(
        total,parseWeight('0.9','kg').milligrams,1
    );

    total=addLineWeight(
        total,parseWeight(100,'g').milligrams,1
    );

    assert.equal(total,1000000);
    assert.equal(billableKilograms(total),1);
});

test('one gram above one kilogram requires two kilograms',()=>{
    let total=parseWeight(1,'kg').milligrams;

    total=addLineWeight(
        total,parseWeight(1,'g').milligrams,1
    );

    assert.equal(billableKilograms(total),2);
});

test('two 1.2 kilogram items require three kilograms',()=>{
    assert.equal(
        billableKilograms(
            addLineWeight(
                0,parseWeight('1.2','kg').milligrams,2
            )
        ),
        3
    );
});

test('exact decimal boundaries do not overcharge',()=>{
    let total=0;

    for(let i=0;i<10;i++){
        total=addLineWeight(
            total,parseWeight('0.1','kg').milligrams,1
        );
    }

    assert.equal(total,1000000);
    assert.equal(billableKilograms(total),1);
});

test('legacy stored values keep their physical meaning',()=>{
    assert.equal(
        parseWeight('0.900','kg').milligrams,
        900000
    );

    assert.equal(
        parseWeight('500.000','g').milligrams,
        500000
    );
});

test('invalid quantities and weight overflow fail safely',()=>{
    assert.throws(()=>addLineWeight(0,500000,0));
    assert.throws(()=>addLineWeight(0,500000,-1));
    assert.throws(()=>addLineWeight(0,500000,1.5));
    assert.throws(()=>addLineWeight(0,-1,1));
    assert.throws(()=>addLineWeight(-1,500000,1));
    assert.throws(()=>addLineWeight(
        Number.MAX_SAFE_INTEGER,500000,1
    ));
});

test('first and additional kilogram charges remain consistent',()=>{
    const charge=mg=>350+(billableKilograms(mg)-1)*100;

    assert.equal(charge(500000),350);
    assert.equal(charge(1000000),350);
    assert.equal(charge(1500000),450);
    assert.equal(charge(2000000),450);
    assert.equal(charge(2400000),550);
});
