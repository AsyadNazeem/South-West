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
        'ItemVariant','ItemPrice','ItemPaymentPrice','InventoryStock','InventoryLocation','ProductReview','DiscountCampaign',
        'DiscountCampaignItem','DiscountCampaignCategory','DiscountCampaignBrand','CampaignFrame','ItemColor','ItemVariantColor']) {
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
    const otherCategory = await db.Category.create({name:'Other',code:'C3'});
    const otherBrand = await db.Brand.create({name:'Unrelated',code:'B4'});
    const warranty = await db.Warranty.create({name:'Collection warranty',code:'W1'});
    const unrelatedWarranty = await db.Warranty.create({name:'Other warranty',code:'W2'});
    await require('../src/migrations/20261204180000-create-store-landing-urls').up(q);
    await fs.writeFile(path.join(storage,'lamp.png'),Buffer.from('89504e470d0a1a0a00000000','hex'));
    const eligible=[];
    for (let i=0;i<23;i++) {
        const public_id=randomUUID();
        const item=await db.Item.create({item_name:'Fixture '+i,item_code:'SKU-'+i,slug:'fixture-'+i,public_id,
            category_id:child.id,brand_id:brand.id,warranty_id:warranty.id},{hooks:false});
        const variant=await db.ItemVariant.create({item_id:item.id,variant_name:'Default',variant_sku:'V-'+i});
        if (i!==22) await db.ItemImage.create({item_id:item.id,file_name:'lamp.png',file_path:'lamp.png'});
        if (i!==21) await db.ItemPrice.create({item_id:item.id,variant_id:variant.id,price_type:'selling',price:100+i});
        if (i===0 || i===20 || i===22) await db.ItemColor.create({item_id:item.id,color_name:i===0?'Red':i===20?'Blue':'Ineligible',hex_code:'#123456'});
        if (i<21) eligible.push(public_id);
    }
    const unrelated=await db.Item.create({item_name:'Other item',item_code:'OTHER',slug:'other-item',public_id:randomUUID(),category_id:otherCategory.id,brand_id:otherBrand.id,warranty_id:unrelatedWarranty.id},{hooks:false});
    const otherVariant=await db.ItemVariant.create({item_id:unrelated.id,variant_name:'Default',variant_sku:'OTHER-V'});
    await db.ItemImage.create({item_id:unrelated.id,file_name:'lamp.png',file_path:'lamp.png'});
    await db.ItemPrice.create({item_id:unrelated.id,variant_id:otherVariant.id,price_type:'selling',price:9999});
    await db.ItemColor.create({item_id:unrelated.id,color_name:'Green',hex_code:'#008000'});
    const app=express();
    app.use('/store/landings',require('../src/routes/storeLandingRoutes'));
    app.get('/store/products',(req,res)=>require('../src/controllers/storeProductController').getStoreProducts(req,res));
    const server=app.listen(0,'127.0.0.1');
    await new Promise(resolve=>server.once('listening',resolve));
    t.after(()=>new Promise(resolve=>server.close(resolve)));
    const get=suffix=>fetch('http://127.0.0.1:'+server.address().port+'/store/landings'+suffix);
    const all=await (await get('')).json();
    assert.equal(all.count,6);
    for(const path of ['/category/audio','/category/headsets','/brand/a']) {
        const first=await (await get(path+'/1')).json();
        const last=await (await get(path+'/2')).json();
        assert.equal(first.pagination.totalProducts,21);
        assert.equal(last.pagination.totalPages,2);
        assert.equal(first.data.length,20);
        assert.deepEqual([...first.data,...last.data].map(p=>p.public_id),eligible.toSorted());
        assert.equal((await get(path+'/3')).status,404);
    }
    const filtered=await (await get('/category/audio/1?minPrice=110&sort=price_desc')).json();
    assert.equal(filtered.pagination.totalProducts,11);
    assert.equal(filtered.data.length,11);
    assert.deepEqual(filtered.data.map(p=>Number(p.price)),Array.from({length:11},(_,i)=>120-i));
    const sorted=await (await get('/brand/a/1?sort=name_asc')).json();
    assert.equal(sorted.data[0].item_name,'Fixture 0');
    const sortedLast=await (await get('/brand/a/2?sort=name_asc')).json();
    assert.equal(sortedLast.data[0].item_name,'Fixture 9');
    const brandFiltered=await (await get('/brand/a/1?categoryIds='+parent.id)).json();
    assert.equal(brandFiltered.pagination.totalProducts,21);
    const emptyBrand=all.data.find(e=>e.kind==='brand' && e.slug==='empty');
    const none=await (await get('/category/audio/1?brandIds='+emptyBrand.id)).json();
    assert.equal(none.pagination.totalProducts,0);
    assert.equal((await get('/brand/a/1?brandIds='+emptyBrand.id)).status,400);
    assert.equal((await get('/category/audio/1?categoryIds='+child.id)).status,400);
    assert.equal((await get('/brand/a/1?preview=1&sort=price_desc')).status,400);
    assert.equal((await get('/brand/a/1?minPrice=200&maxPrice=100')).status,400);
    assert.equal((await get('/brand/a/1?sort=invalid')).status,400);
    const empty=await (await get('/brand/empty/1')).json();
    assert.equal(empty.entity.slug,'empty');
    assert.equal(empty.pagination.totalProducts,0);
    for(const path of ['/brand/disabled/1','/brand/missing/1','/brand/a/00','/invalid/a/1','/brand/a%27%20OR%201/1'])
        assert.equal((await get(path)).status,404);
    const facetResponse=await get('/category/audio/filters');
    assert.equal(facetResponse.status,200);
    assert.equal(facetResponse.headers.get('cache-control'),'no-store');
    const facets=(await facetResponse.json()).data;
    assert.equal(facets.totalProducts,21);
    assert.equal(facets.minPrice,100);
    assert.equal(facets.maxPrice,120);
    assert.deepEqual(facets.brands.map(x=>x.name),['A']);
    assert.deepEqual(facets.warranties.map(x=>x.name),['Collection warranty']);
    assert.deepEqual(facets.colors.map(x=>x.name),['Blue','Red']);
    const brandFacets=(await (await get('/brand/a/filters')).json()).data;
    assert.deepEqual(brandFacets.categories.map(x=>x.name),['Audio','Headsets']);
    assert.deepEqual(brandFacets.brands,[]);
    const emptyFacets=(await (await get('/brand/empty/filters')).json()).data;
    assert.equal(emptyFacets.totalProducts,0);
    assert.equal(emptyFacets.minPrice,null);
    assert.deepEqual(emptyFacets.colors,[]);
    assert.equal((await get('/brand/missing/filters')).status,404);
    assert.equal((await get('/brand/a/filters?sort=price_desc')).status,400);
    // Search relevance must rank the primary matching taxonomy before accessories,
    // including products whose model names omit the search word.
    await db.Category.update({name:'Laptops'},{where:{id:parent.id}});
    await db.Category.update({name:'Notebook Computers'},{where:{id:child.id}});
    await db.Item.update({item_name:'Laptop cooling pad'},{where:{id:unrelated.id},hooks:false});
    const productOrigin='http://127.0.0.1:'+server.address().port+'/store/products';
    async function search(params) {
        const response=await fetch(productOrigin+'?'+new URLSearchParams(params));
        assert.equal(response.status,200);
        const json=await response.json();
        assert.equal(json.success,true);
        return json;
    }
    const searchParams={paginate:'1',limit:'20',sort:'relevance',search:'laptop',order:'stable'};
    const firstSearch=await search({...searchParams,seed:'a'.repeat(32)});
    const repeated=await search({...searchParams,seed:'b'.repeat(32)});
    assert.equal(firstSearch.data.length,20);
    assert.ok(firstSearch.data.every(row=>String(row.category_id)===String(child.id)));
    assert.deepEqual(repeated.data.map(row=>row.public_id),firstSearch.data.map(row=>row.public_id));
    assert.ok(firstSearch.pagination.nextCursor);
    const nextSearch=await search({...searchParams,seed:firstSearch.pagination.seed,cursor:firstSearch.pagination.nextCursor});
    assert.equal(nextSearch.data.length,2);
    assert.equal(nextSearch.data.at(-1).item_name,'Laptop cooling pad');
    assert.equal(new Set([...firstSearch.data,...nextSearch.data].map(row=>row.public_id)).size,22);
    const explicitlySorted=await search({...searchParams,sort:'price_desc'});
    assert.equal(explicitlySorted.data[0].item_name,'Laptop cooling pad');
    const plain={paginate:'1',limit:'20',sort:'relevance',order:'stable'};
    assert.deepEqual((await search({...plain,seed:'c'.repeat(32)})).data.map(row=>row.public_id),
        (await search({...plain,seed:'d'.repeat(32)})).data.map(row=>row.public_id));
    const wrongOrder=await fetch(productOrigin+'?'+new URLSearchParams({...searchParams,order:'random'}));
    assert.equal(wrongOrder.status,400);
    await db.Category.update({is_active:false},{where:{id:parent.id}});
    assert.equal((await get('/category/headsets/filters')).status,404);
    assert.equal((await get('/category/headsets/1')).status,404);
    await db.sequelize.query('RENAME TABLE store_landing_urls TO unavailable_registry');
    assert.equal((await get('/brand/a/1')).status,503);
    assert.equal((await get('/brand/a/filters')).status,503);
});
