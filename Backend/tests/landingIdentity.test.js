'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {Sequelize, DataTypes} = require('sequelize');
const {slugBase,reserveSlug} = require('../src/utils/landingIdentity');
const {visibleEntities,inventory} = require('../src/services/storeLandings');
const migration = require('../src/migrations/20261204180000-create-store-landing-urls');
const {verifyDisposableLandingDatabase} = require('./helpers/landingTestDatabase');

test('slug normalization and visibility through active ancestors',()=>{
    assert.equal(slugBase('  Écran / A+++ ','category'),'ecran-a');
    assert.equal(slugBase('සිංහල','brand'),'brand');
    const row = {kind:'category',name:'a',slug:'a',parent_id:null,is_active:1,id:1};
    const child = {...row,id:2,slug:'b',parent_id:1};
    assert.deepEqual(visibleEntities([row,child])[1].ancestors,['1']);
    assert.deepEqual(visibleEntities([{...row,is_active:0},child]),[]);
    assert.throws(()=>visibleEntities([{...row,parent_id:2},child]),/hierarchy/);
});

test('migration retries, concurrent collisions, renames, deletion and retained URL reservations',
    {skip:!process.env.SW_TEST_DB_SOCKET},async t=>{
    await verifyDisposableLandingDatabase();
    const name = 'sw_landing_'+randomUUID().replaceAll('-','');
    const options = {dialect:'mysql',dialectOptions:{socketPath:process.env.SW_TEST_DB_SOCKET},logging:false};
    const admin = new Sequelize('mysql','root','',options);
    await admin.query('CREATE DATABASE '+name);
    const db = new Sequelize(name,'root','',options);
    t.after(async()=>{await db.close();await admin.query('DROP DATABASE '+name);await admin.close()});
    for(const table of ['categories','brands']) {
        await db.getQueryInterface().createTable(table,{id:{type:DataTypes.BIGINT.UNSIGNED,primaryKey:true,autoIncrement:true},name:DataTypes.STRING,
            description:DataTypes.TEXT,image_url:DataTypes.STRING,is_active:DataTypes.BOOLEAN,...(table==='categories'?{parent_id:DataTypes.BIGINT.UNSIGNED}:{})});
        await db.query('INSERT INTO '+table+" (name,is_active) VALUES ('Écran',1),('Ecran!',1)");
    }
    await migration.up(db.getQueryInterface());
    await migration.up(db.getQueryInterface());
    await db.query('ALTER TABLE store_landing_urls DROP PRIMARY KEY, ADD PRIMARY KEY(entity_id,kind)');
    await assert.rejects(migration.up(db.getQueryInterface()), /primary key/);
    await db.query('ALTER TABLE store_landing_urls DROP PRIMARY KEY, ADD PRIMARY KEY(kind,entity_id)');
    await db.query("UPDATE store_landing_urls SET slug='INVALID' WHERE kind='brand' AND entity_id=1");
    await assert.rejects(migration.up(db.getQueryInterface()), /Invalid existing landing reservation/);
    await db.query("UPDATE store_landing_urls SET slug='ecran' WHERE kind='brand' AND entity_id=1");
    await migration.up(db.getQueryInterface());
    const rows=await inventory(db);
    assert.equal(rows.length,4);
    assert.deepEqual(rows.filter(r=>r.kind==='category').map(r=>r.slug),['ecran','ecran-2']);
    await db.query("UPDATE brands SET name='Renamed' WHERE id=1");
    assert.equal((await inventory(db)).find(r=>r.name==='Renamed').slug,'ecran');
    await db.query('DELETE FROM brands WHERE id=1');
    const create = () => db.transaction(async transaction=>{
        const [id]=await db.query("INSERT INTO brands (name,is_active) VALUES ('Ecran',1)",{transaction});
        return reserveSlug(db,transaction,'brand',{id,name:'Ecran'});
    });
    const slugs=await Promise.all([create(),create()]);
    assert.equal(new Set(slugs).size,2);
    assert.ok(slugs.every(s=>s!=='ecran'));
});
