'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {randomUUID} = require('node:crypto');
const express = require('express');
const mysql = require('mysql2/promise');
const {verifyDisposableLandingDatabase} = require('./helpers/landingTestDatabase');

test('real landing endpoints apply storefront eligibility, ordered boundaries, hierarchy and genuine error responses',
    {skip:!process.env.SW_TEST_DB_SOCKET}, async t => {
    await verifyDisposableLandingDatabase();
    const socketPath = process.env.SW_TEST_DB_SOCKET;
    const schema = 'sw_landings_http_'+randomUUID().replaceAll('-','');
    const admin = await mysql.createConnection({user:'root',socketPath});
    await admin.query('CREATE DATABASE '+schema);
    const storage = await fs.mkdtemp(path.join(os.tmpdir(),'sw-landing-images-'));
    process.env.UPLOAD_ROOT = storage;
    process.env.NODE_ENV = 'test';
    require('../src/config/sequelize-config').test = {dialect:'mysql',username:'root',database:schema,dialectOptions:{socketPath},logging:false};
    const db = require('../src/models');
    t.after(async()=>{
        await db.sequelize.close();
        await admin.query('DROP DATABASE '+schema);
        await admin.end();
        await fs.rm(storage,{recursive:true,force:true});
    });
    const q = db.sequelize.getQueryInterface();
    for (const name of ['Item','Brand','Category','Warranty','ItemImage','ItemSpecificationValue','ItemSpecification',
        'ItemVariant','ItemPrice','InventoryStock','InventoryLocation','ProductReview','DiscountCampaign',
        'DiscountCampaignItem','DiscountCampaignCategory','DiscountCampaignBrand','CampaignFrame']) {
        const m = db[name];
        const attrs = Object.fromEntries(Object.entries(m.rawAttributes).filter(([,v])=>v.type.key !== 'VIRTUAL').map(([key,v])=>{
            const {references,onDelete,onUpdate,...attr}=v;
            return [key,attr];
        }));
        await q.createTable(m.tableName,attrs);
    }
    const brand = await db.Brand.create({name:'A',code:'B1'});
    await db.Brand.create({name:'Empty',code:'B2'});
    await db.Brand.create({name:'Disabled',code:'B3',is_active:false});
    const parent = await db.Category.create({name:'Audio',code:'C1'});
    const child = await db.Category.create({name:'Headsets',code:'C2',parent_id:parent.id});
    await require('../src/migrations/20261204180000-create-store-landing-urls').up(q);
    await fs.writeFile(path.join(storage,'lamp.png'),Buffer.from('89504e470d0a1a0a00000000','hex'));
    const eligible=[];
    for (let i=0;i<23;i++) {
        const public_id=randomUUID();
        const item=await db.Item.create({item_name:'Fixture '+i,item_code:'SKU-'+i,slug:'fixture-'+i,public_id,
            category_id:child.id,brand_id:brand.id},{hooks:false});
        const variant=await db.ItemVariant.create({item_id:item.id,variant_name:'Default',variant_sku:'V-'+i});
        if (i!==22) await db.ItemImage.create({item_id:item.id,file_name:'lamp.png',file_path:'lamp.png'});
        if (i!==21) await db.ItemPrice.create({item_id:item.id,variant_id:variant.id,price_type:'selling',price:100});
        if (i<21) eligible.push(public_id);
    }
    const app=express();
    app.use('/store/landings',require('../src/routes/storeLandingRoutes'));
    const server=app.listen(0,'127.0.0.1');
    await new Promise(resolve=>server.once('listening',resolve));
    t.after(()=>new Promise(resolve=>server.close(resolve)));
    const get=suffix=>fetch('http://127.0.0.1:'+server.address().port+'/store/landings'+suffix);
    const all=await (await get('')).json();
    assert.equal(all.count,4);
    for(const path of ['/category/audio','/category/headsets','/brand/a']) {
        const first=await (await get(path+'/1')).json();
        const last=await (await get(path+'/2')).json();
        assert.equal(first.pagination.totalProducts,21);
        assert.equal(last.pagination.totalPages,2);
        assert.equal(first.data.length,20);
        assert.deepEqual([...first.data,...last.data].map(p=>p.public_id),eligible.toSorted());
        assert.equal((await get(path+'/3')).status,404);
    }
    const empty=await (await get('/brand/empty/1')).json();
    assert.equal(empty.entity.slug,'empty');
    assert.equal(empty.pagination.totalProducts,0);
    for(const path of ['/brand/disabled/1','/brand/missing/1','/brand/a/00','/invalid/a/1','/brand/a%27%20OR%201/1'])
        assert.equal((await get(path)).status,404);
    await db.Category.update({is_active:false},{where:{id:parent.id}});
    assert.equal((await get('/category/headsets/1')).status,404);
    await db.sequelize.query('RENAME TABLE store_landing_urls TO unavailable_registry');
    assert.equal((await get('/brand/a/1')).status,503);
});
