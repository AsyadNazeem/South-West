'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const mysql=require('mysql2/promise');
const {Op,DataTypes}=require('sequelize');

test('disposable engine validates Merchant migration, retries, SQL prices, catalog facets and review exclusions',
    {skip:!process.env.SW_TEST_DB_SOCKET},async t=>{
    const socketPath=process.env.SW_TEST_DB_SOCKET, name='sw_merchant_'+randomUUID().replaceAll('-','');
    const admin=await mysql.createConnection({user:'root',socketPath});
    await admin.query('CREATE DATABASE '+name);
    process.env.NODE_ENV='test';
    require('../src/config/sequelize-config').test={database:name,dialect:'mysql',username:'root',logging:false,dialectOptions:{socketPath}};
    const db=require('../src/models');
    t.after(async()=>{await db.sequelize.close();await admin.query('DROP DATABASE '+name);await admin.end();});
    await db.sequelize.sync();
    const q=db.sequelize.getQueryInterface();
    await require('../src/migrations/20261204120000-create-product-url-history').up(q,DataTypes);
    const item=await db.sequelize.transaction(transaction=>db.Item.create({item_code:'FIX',item_name:'Fixture',public_id:randomUUID(),slug:'fixture'},
        {transaction}));
    const brand=await db.Brand.create({name:'Fixture',code:'BR-F'});
    const category=await db.Category.create({name:'Fixture',code:'CAT-F'});
    await item.update({brand_id:brand.id,category_id:category.id});
    const variant=await db.ItemVariant.create({item_id:item.id,variant_name:'Blue',variant_sku:'FIX-B'});
    const migration=require('../src/migrations/20261205180000-create-merchant-review-and-sync');
    await migration.up(q);await migration.up(q);
    const sql=db.sequelize.query.bind(db.sequelize);
    const now=new Date('2026-10-01T12:00:00.000Z');
    const service=require('../src/services/customerPricingService');
    const campaignService=require('../src/services/discountCampaignService');
    const {getEligibleProductPage,getEligibleBrandIds,getLandingFacetRows}=require('../src/utils/storeProductListingQuery');
    const selling=(price,extra)=>db.ItemPrice.create({item_id:item.id,variant_id:variant.id,price_type:'selling',price,...extra});
    await selling(2000,{variant_id:null});
    let campaigns=[];
    async function parity(expected) {
        const params={sequelize:db.sequelize,now,campaigns,imageItemIds:[item.id],limit:20,seed:'a'.repeat(32)};
        const offers=await service.resolveCatalogOffers({...db,Op,...campaignService},{items:[item],variants:[variant],now,campaigns});
        assert.equal(offers.get(String(variant.id))?.final_price ?? null,expected);
        const rows=await getEligibleProductPage({...params,sort:'price_asc'});
        assert.deepEqual(rows.map(r=>Number(r.sort_value)),expected===null?[]:[expected]);
        assert.deepEqual((await getEligibleBrandIds(params)).map(String),expected===null?[]:[String(brand.id)]);
        assert.deepEqual((await getLandingFacetRows({...params,kind:'category',ids:[category.id]})).map(r=>Number(r.price)),expected===null?[]:[expected]);
    }
    await parity(null);
    await selling(50.05,{effective_from:now,effective_to:now});
    await parity(50.05);
    await selling(200,{effective_from:new Date(now.getTime()+1000)});
    await selling(300,{effective_to:new Date(now.getTime()-1000)});
    await selling(400,{currency:'USD'});
    await parity(50.05);
    const payment=await db.ItemPaymentPrice.create({item_id:item.id,variant_id:variant.id,price:65.05,payment_method:'cash'});
    await parity(65.05);
    for(const [type,target] of [['all_products',{}],['selected_products',{campaignItems:[{item_id:item.id}]}],
        ['category',{campaignCategories:[{category_id:category.id}]}],['brand',{campaignBrands:[{brand_id:brand.id}]}]]) {
        campaigns=[{id:3,target_type:type,...target,discount_type:'percentage',discount_value:'10.00'}];
        await parity(58.54);
    }
    campaigns.push({id:2,target_type:'all_products',discount_type:'fixed_amount',discount_value:'9.55'});
    await parity(55.5);
    campaigns[1].discount_value='1000';await parity(null);
    campaigns=[];await payment.update({price:0});await parity(null);
    await payment.update({is_active:false});await parity(50.05);
    await selling(0,{effective_from:now});await parity(null);
    const other=await db.ItemVariant.create({item_id:item.id,variant_sku:'FIX-R',variant_name:'Red'});
    const values="(variant_id,gtin,evidence,reviewed_by,reviewed_at) VALUES (?,?,'fixture',1,UTC_TIMESTAMP())";
    await sql('INSERT INTO merchant_variant_reviews '+values,{replacements:[variant.id,'012345678905']});
    await assert.rejects(sql('INSERT INTO merchant_variant_reviews '+values,{replacements:[other.id,'00012345678905']}));
    const sync=require('../src/services/merchantSync');
    const config={enabled:true,dryRun:false}, sent=[];
    const payload={offerId:'sw-v-'+variant.id}, offer={offerId:payload.offerId,reasons:[],hash:'a'.repeat(64),payload};
    const run=()=>sync.synchronize({apply:true,config,api:{check:async()=>{},insert:async p=>sent.push(p)},catalog:async()=>[offer]});
    assert.equal((await run()).submitted,1);assert.equal((await run()).submitted,0);assert.equal(sent.length,1);
    // An older fresh successful hash must not suppress a failed offer.
    await sql("UPDATE merchant_offer_sync SET result='failed' WHERE offer_id=?",
        {replacements:[offer.offerId]});
    assert.equal((await run()).submitted,1);
    assert.equal(sent.length,2);
    assert.equal((await run()).submitted,0);

    assert.equal((await sync.synchronize({apply:true,config:{enabled:false,dryRun:true}})).outcome,'skipped');

    // Final Phase 4B integration: real delivery tables,
    // review evidence, policy approval and dry-run reconciliation.

    const district=await db.DeliveryDistrict.create({
        district_name:'Fixture District',
        status:1
    });

    const area=await db.DeliveryArea.create({
        district_id:district.id,
        area_name:'Fixture Area',
        first_kg_charge:350,
        additional_kg_charge:100,
        status:1
    });

    await item.update({
        shipping_weight:2.4,
        shipping_weight_unit:'kg',
        shipping_weight_verified:true,
        description:'<p>Fixture product</p>',
        condition:'new'
    });

    const {merchantCatalog}=require('../src/services/merchantCatalog');

    // Required singleton settings for the disposable database.
    await db.StockConfirmationSetting.findOrCreate({
        where:{id:1},
        defaults:{
            enabled:true,
            threshold:50000,
            primary_phone:'0770000000',
            primary_whatsapp:true,
            secondary_phone:null,
            secondary_whatsapp:false
        }
    });


    // Verify the real catalogue service can reuse a caller's
    // transaction without performing external crawl requests.
    await db.sequelize.transaction(
        {isolationLevel:'SERIALIZABLE'},
        async transaction => {
            const rows = await merchantCatalog({
                transaction,
                validateCrawl:false
            });

            assert.ok(rows.length >= 2);

            const row = rows.find(
                entry => entry.offerId === 'sw-v-' + variant.id
            );

            assert.ok(row);
            assert.equal(
                row.review.verified_identifiers.gtin,
                '012345678905'
            );
        }
    );

    console.log('PASS: Real catalogue supports caller transaction');

    const initialRows=await merchantCatalog();

    const initial=initialRows.find(
        row=>row.offerId==='sw-v-'+variant.id
    );

    assert.ok(initial);
    assert.equal(initial.review.variant_id,String(variant.id));
    assert.equal(initial.review.verified_identifiers.gtin,'012345678905');
    assert.equal(initial.review.verification_evidence,'fixture');

    const shipping=initial.review.shipping_coverage;

    assert.equal(shipping.district_count,1);
    assert.equal(shipping.area_count,1);
    assert.equal(shipping.billable_kg,3);
    assert.equal(shipping.minimum_cod_charge,550);
    assert.equal(shipping.maximum_cod_charge,550);
    assert.match(shipping.rate_fingerprint,/^[a-f0-9]{64}$/);

    assert.equal(shipping.approved,false);
    assert.equal(initial.review.return_policy.approved,false);

    assert.ok(initial.reasons.some(
        reason=>reason.code==='SHIPPING_CONFIGURATION_MISSING'
    ));

    assert.ok(initial.reasons.some(
        reason=>reason.code==='RETURN_POLICY_REVIEW_REQUIRED'
    ));

    // These approvals exist only inside this disposable test.
    const fixturePolicy={
        MERCHANT_SHIPPING_APPROVED:'true',
        MERCHANT_SHIPPING_MAX_KG:'5',
        MERCHANT_SHIPPING_RATE_FINGERPRINT:shipping.rate_fingerprint,
        MERCHANT_SHIPPING_POLICY_REFERENCE:'FIXTURE-SHIPPING',
        MERCHANT_RETURNS_APPROVED:'true',
        MERCHANT_RETURN_POLICY_REFERENCE:'FIXTURE-RETURNS',
        MERCHANT_RETURN_POLICY_URL:'https://southwest.lk/returns'
    };

    const priorEnv=Object.fromEntries(
        Object.keys(fixturePolicy).map(key=>[key,process.env[key]])
    );

    try {
        Object.assign(process.env,fixturePolicy);

        const approved=(await merchantCatalog()).find(
            row=>row.offerId==='sw-v-'+variant.id
        );

        assert.equal(
            approved.review.shipping_coverage.approved,
            true
        );

        assert.equal(
            approved.review.return_policy.approved,
            true
        );

        await area.update({first_kg_charge:400});

        const changed=(await merchantCatalog()).find(
            row=>row.offerId==='sw-v-'+variant.id
        );

        assert.equal(
            changed.review.shipping_coverage.approved,
            false
        );

        assert.equal(
            changed.review.shipping_coverage.maximum_cod_charge,
            600
        );

        assert.ok(
            changed.review.shipping_coverage.reasons.includes(
                'SHIPPING_CONFIGURATION_NOT_VERIFIED'
            )
        );

        await area.update({status:0});

        const uncovered=(await merchantCatalog()).find(
            row=>row.offerId==='sw-v-'+variant.id
        );

        assert.equal(
            uncovered.review.shipping_coverage.approved,
            false
        );

        assert.ok(
            uncovered.review.shipping_coverage.reasons.includes(
                'DISTRICT_WITHOUT_ACTIVE_AREA'
            )
        );

    } finally {
        for (const [key,value] of Object.entries(priorEnv)) {
            if (value===undefined) delete process.env[key];
            else process.env[key]=value;
        }
    }

    const beforePreview=sent.length;

    const preview=await sync.synchronize({
        apply:false,
        api:{
            check:async()=>{throw new Error('Unexpected remote request');},
            insert:async()=>{throw new Error('Unexpected remote write');}
        }
    });

    assert.equal(preview.outcome,'dry-run');
    assert.ok(preview.offers.length>=2);
    assert.equal(preview.reconciliation.automaticDeletion,false);

    assert.ok(preview.reconciliation.offers.some(
        row=>row.offerId==='sw-v-'+variant.id
    ));

    assert.equal(sent.length,beforePreview);

    console.log('PASS: Real Merchant catalog query');
    console.log('PASS: Identifier evidence retrieval');
    console.log('PASS: Real COD shipping calculation');
    console.log('PASS: Policy approval safeguards');
    console.log('PASS: Changed rate invalidates shipping approval');
    console.log('PASS: Missing active delivery area detected');
    console.log('PASS: Dry-run reconciliation without remote requests');

    await migration.down(q);await migration.up(q);
    assert.equal((await db.sequelize.query('SELECT * FROM merchant_variant_reviews'))[0].length,0);
});
