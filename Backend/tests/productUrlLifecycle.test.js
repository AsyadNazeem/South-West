'use strict';

// Optional real-engine rehearsal. An explicitly supplied Unix socket and a new,
// random database keep all writes in the disposable fixture.
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { Sequelize, DataTypes } = require('sequelize');
const express = require('express');

test('product URL lifecycle on an isolated SQL engine and HTTP server',
    { skip: !process.env.SW_TEST_DB_SOCKET, timeout:120000 }, async t => {
    const socketPath = process.env.SW_TEST_DB_SOCKET;
    assert.ok(path.isAbsolute(socketPath) && (await fs.stat(socketPath)).isSocket());
    const schema = 'sw_lifecycle_' + randomUUID().replaceAll('-','');
    const connect = name => new Sequelize(name,'root','',{dialect:'mysql',logging:false,dialectOptions:{socketPath}});
    const admin = connect('mysql');
    await admin.query('CREATE DATABASE ' + schema);
    const sequelize = connect(schema);
    const temp = await fs.mkdtemp(path.join(os.tmpdir(),'sw-lifecycle-'));
    t.after(async () => {
        await sequelize.close();
        await admin.query('DROP DATABASE ' + schema);
        await admin.close();
        await fs.rm(temp,{recursive:true,force:true});
    });
    process.env.UPLOAD_ROOT = temp;
    const db = {sequelize, Sequelize};
    for (const name of ['Item','ItemVariant','ItemImage','ItemPrice','ItemPaymentPrice']) {
        db[name] = require('../src/models/'+name)(sequelize, DataTypes);
        await db[name].sync();
    }
    // Campaign contents are isolated from commercial data. Use real campaign math.
    let campaigns = [];
    db.DiscountCampaign = {findAll:async () => campaigns};
    require.cache[require.resolve('../src/models')] = {exports:db};
    const migration = require('../src/migrations/20261204120000-create-product-url-history');
    const q = sequelize.getQueryInterface();
    const {allocateSlug, resolveToken, retireItem} = require('../src/services/productUrlService');
    const seed = name => ({slug:name, item_name:name, public_id:randomUUID(), item_code:randomUUID()});
    const initial = await db.Item.create(seed('original'),{hooks:false});
    const token = (slug,item=initial) => slug+'-'+item.public_id;
    const create = name => sequelize.transaction(transaction=>db.Item.create(seed(name),{transaction}));
    await t.test('repeatable migration, protected backfill and preserved identity', async () => {
        const original = await db.Item.findByPk(initial.id);

        await migration.up(q,DataTypes);

        const readHistory = async () => {
            const [rows] = await sequelize.query(
                `SELECT public_id, slug, created_at
                 FROM product_url_history
                 ORDER BY public_id, slug`
            );

            return rows;
        };

        const baseline = await readHistory();

        assert.equal(baseline.length,1);
        assert.equal(baseline[0].public_id,original.public_id);
        assert.equal(baseline[0].slug,original.slug);
        assert.ok(baseline[0].created_at);

        // Ensure a timestamp rewrite cannot pass unnoticed.
        await new Promise(resolve => setTimeout(resolve,1100));

        await migration.up(q,DataTypes);

        assert.deepEqual(await readHistory(),baseline);

        await assert.rejects(
            migration.down(q),
            /Automatic rollback is disabled/
        );

        const tables = await q.showAllTables();

        for (const table of [
            'product_url_history',
            'product_url_retirements',
            'product_url_lifecycle_lock'
        ]) {
            assert.ok(tables.includes(table));
        }

        assert.deepEqual(await readHistory(),baseline);

        const [locks] = await sequelize.query(
            'SELECT id FROM product_url_lifecycle_lock'
        );

        assert.equal(locks.length,1);
        assert.equal(Number(locks[0].id),1);

        await migration.up(q,DataTypes);

        assert.deepEqual(await readHistory(),baseline);

        const current = await db.Item.findByPk(initial.id);

        assert.deepEqual(
            current.toJSON(),
            original.toJSON()
        );
    });
    await t.test('product creation safety and rollback', async () => {
        const count = await db.Item.count();

        await assert.rejects(
            db.Item.create(seed('unsafe-create')),
            /creation requires a transaction/
        );

        await assert.rejects(
            db.Item.bulkCreate([seed('unsafe-bulk-create')]),
            /Bulk product creation/
        );

        assert.equal(await db.Item.count(),count);

        const fixture = seed('rollback-create');

        await assert.rejects(
            sequelize.transaction(async transaction => {
                await db.Item.create(fixture,{transaction});
                throw new Error('intentional creation rollback');
            }),
            /intentional creation rollback/
        );

        assert.equal(
            await db.Item.count({
                where:{public_id:fixture.public_id}
            }),
            0
        );

        const [history] = await sequelize.query(
            'SELECT public_id FROM product_url_history WHERE public_id=:id',
            {replacements:{id:fixture.public_id}}
        );

        assert.equal(history.length,0);

        const created = await create('safe-create');

        const [savedHistory] = await sequelize.query(
            'SELECT public_id FROM product_url_history WHERE public_id=:id',
            {replacements:{id:created.public_id}}
        );

        assert.equal(savedHistory.length,1);
    });

    await t.test('model lifecycle mutation protections', async () => {
        const fixture = await create('protected-fixture');

        const originalId = fixture.public_id;
        const originalSlug = fixture.slug;

        await assert.rejects(
            fixture.update({public_id:randomUUID()}),
            /immutable/
        );

        await fixture.reload();

        await assert.rejects(
            fixture.update({slug:'unauthorized-rename'}),
            /require a transaction/
        );

        await fixture.reload();

        await assert.rejects(
            fixture.update({is_active:false}),
            /require a transaction/
        );

        await fixture.reload();

        for (const changes of [
            {public_id:randomUUID()},
            {slug:'bulk-rename'},
            {is_active:false},
            {item_name:'Bulk rename'}
        ]) {
            await assert.rejects(
                db.Item.update(changes,{
                    where:{id:fixture.id}
                }),
                /Bulk product lifecycle updates/
            );
        }

        await assert.rejects(
            db.Item.upsert({
                ...seed('upsert-fixture'),
                id:fixture.id
            }),
            /upserts are not supported/
        );

        await fixture.reload();

        assert.equal(fixture.public_id,originalId);
        assert.equal(fixture.slug,originalSlug);
        assert.equal(fixture.is_active,true);

        await sequelize.transaction(transaction =>
            fixture.update({is_active:false},{transaction}));

        await fixture.reload();
        assert.equal(fixture.is_active,false);

        await sequelize.transaction(transaction =>
            fixture.update({is_active:true},{transaction}));

        await fixture.reload();
        assert.equal(fixture.is_active,true);

        await retireItem(fixture.id,null,1);

        await fixture.reload();

        await assert.rejects(
            sequelize.transaction(transaction =>
                fixture.update({is_active:true},{transaction})),
            /Retired products cannot/
        );

        await fixture.reload();

        await assert.rejects(
            sequelize.transaction(transaction =>
                fixture.update({slug:'retired-rename'},{transaction})),
            /Retired products cannot/
        );

        await fixture.reload();

        assert.equal(fixture.is_active,false);
        assert.equal(fixture.slug,originalSlug);
        assert.equal(fixture.public_id,originalId);
    });

    const other = await create('replacement');
    const inactive = await create('inactive');
    await sequelize.transaction(transaction =>
        inactive.update({is_active:false},{transaction}));
    async function addEligible(item) {
        const variant=await db.ItemVariant.create({item_id:item.id, variant_sku:randomUUID(),variant_name:'Default'});
        const price=await db.ItemPrice.create({item_id:item.id,variant_id:variant.id,price_type:'selling',price:1000});
        const image=await db.ItemImage.create({item_id:item.id,file_name:'lamp.png',file_path:'lamp.png'});
        return {variant,price,image};
    }
    await fs.writeFile(path.join(temp,'lamp.png'),Buffer.from('89504e470d0a1a0a00000000','hex'));
    const {variant,price,image}=await addEligible(initial);
    await addEligible(other);
    const customer=path.resolve(__dirname,'../../Frontend/Customer');
    const web=path.join(temp,'dist');
    await fs.mkdir(web);
    await fs.copyFile(path.join(customer,'public/product-route.php'),path.join(web,'product-route.php'));
    let stock = 0;
    let failLookup=false;
    const app=express();
    app.use(express.json());
    const routes=require('proxyquire').noCallThru()('../src/routes/itemRoutes',{
        '../middleware/authMiddleware': (req,res,next)=>{
            if (!req.get('fixture-role')) return res.sendStatus(401);
            req.user={id:1};
            req.authorizationPermissionsPromise=Promise.resolve(new Set(req.get('fixture-role') === 'manager' ? ['products.delete'] : ['products.update']));
            next();
        },
    });
    app.use('/items',routes);
    app.get('/api/store/products/resolve/:token',async(req,res,next)=>{
        if (failLookup) return res.type('html').send('<html>Service unavailable</html>');
        try { res.json(await resolveToken(req.params.token)); } catch(err) { next(err); }
    });
    app.get('/api/store/products', async(req,res,next)=>{
        try {
            const data=[];
            for (const row of await db.Item.findAll()) {
                if ((await resolveToken(token(row.slug,row))).status===200) data.push({...row.toJSON(),price:1000,image:"https://api.southwest.lk/uploads/lamp.png",in_stock:stock>0,available_quantity:stock});
            }
            res.json({data,pagination:{hasMore:false,nextCursor:null}});
        } catch(err) { next(err); }
    });
    app.get('/api/store/products/:id/variants',(req,res)=>res.json({data:[{id:1,is_active:true,is_default:true,selling_price:1000,currency:"LKR",available_quantity:stock}]}));
    const api=app.listen(0,'127.0.0.1');
    await once(api,'listening');
    t.after(()=>api.close());
    const apiPort=api.address().port;
    const postRetire=(role,confirmed,replacement=null)=>fetch('http://127.0.0.1:'+apiPort+'/items/'+initial.id+'/retire',{
        method:'POST',headers:{'content-type':'application/json',...(role ? {'fixture-role':role} : {})},
        body:JSON.stringify({confirmed,replacement_public_id:replacement})});
    await t.test('item retirement requires authentication, delete permission and explicit confirmation',async()=>{
        assert.equal((await postRetire(null,true)).status,401);
        assert.equal((await postRetire('editor',true)).status,403);
        assert.equal((await postRetire('manager',false)).status,400);
        assert.equal((await db.Item.findByPk(initial.id)).is_active,true);
    });
    const free=require('node:net').createServer().listen(0,'127.0.0.1');
    await once(free,'listening');
    const port=free.address().port;
    await new Promise(r=>free.close(r));
    await fs.writeFile(path.join(web,'app-shell.html'),'<html><head><title>Shop</title></head><div id="app"></div></html>');
    const gateway=spawn('php',['-S','127.0.0.1:'+port,path.join(web,'product-route.php')],{cwd:web,
        env:{...process.env,SW_PRODUCT_RESOLVER_LOOPBACK_PORT:String(apiPort)},stdio:['ignore','ignore','pipe']});
    gateway.stderr.resume();
    t.after(()=>gateway.kill());
    const get = name => fetch('http://127.0.0.1:'+port+'/product/'+name,{redirect:'manual'});
    const generate = async () => {
        const {promisify}=require('node:util');
        const run=promisify(require('node:child_process').execFile);
        // Fresh staging tree mirrors the refresh wrapper. Keep the PHP gateway
        // in its own document root so old HTML remains present during transitions.
        const stage=await fs.mkdtemp(path.join(temp,'stage-'));
        await fs.mkdir(path.join(stage,'dist'));
        await fs.writeFile(path.join(stage,'dist/index.html'),'<html><head><title>South West</title></head><body><div id="app"></div></body></html>');
        await run(process.execPath,[path.join(customer,'scripts/generate-sitemap.mjs')],{cwd:stage,env:{...process.env,
            SW_SEO_STRICT_REFRESH:'1',VITE_API_URL:'http://127.0.0.1:'+apiPort+'/api'}});
        await fs.cp(path.join(stage,'dist'),web,{recursive:true});
        return fs.readFile(path.join(web,'sitemap.xml'),'utf8');
    };
    async function rename(name, fail=false) {
        await sequelize.transaction(async tx=>{
            const row=await db.Item.findByPk(initial.id,{lock:true,transaction:tx});
            const slug=await allocateSlug(name,tx,row.id);
            await row.update({item_name:name,slug},{transaction:tx});
            if(fail) throw Error('simulated failure');
        });
    }
    await t.test('strict generated HTML and sitemap, stable identity and historical HTTP redirects',async()=>{
        assert.match(await generate(),new RegExp(token('original')));
        const original=await get(token('original'));
        assert.equal(original.status,200);
        assert.match(await original.text(),/application\/ld\+json/);
        failLookup=true;
        const unavailable=await get(token('original'));
        assert.equal(unavailable.status,503);
        assert.doesNotMatch(await unavailable.text(),/application\/ld\+json/);
        failLookup=false;
        await rename('First rename');
        const fresh = await get(token('first-rename'));
        assert.equal(fresh.status,200);
        assert.match(await fresh.text(),new RegExp('/product/'+token('first-rename')));
        await rename('Final name');
        await assert.rejects(rename('Rolled back',true));
        const map=await generate();
        assert.ok(map.includes(token('final-name')) && !map.includes(token('original')));
        for (const old of ['original','first-rename']) {
            const response=await get(token(old)+'?utm_source=ad');
            assert.equal(response.status,301);
            assert.equal(response.headers.get('Location'),'https://southwest.lk/product/'+token('final-name')+'?utm_source=ad');
        }
        assert.equal((await get(token('rolled-back'))).status,404);
        assert.equal((await get(token('invented'))).status,404);
        assert.equal((await get('invalid')).status,404);
        assert.equal((await get('broken-00000000-000-0000-0000-000000000000')).status,404);
        assert.equal((await get('unknown-'+randomUUID())).status,404);
    });
    await t.test('concurrent renames, slug collision and temporary availability restoration',async()=>{
        await Promise.all([rename('Concurrent A'),rename('Concurrent B')]);
        await rename('Replacement');
        const name=token('replacement-2');
        await generate();
        assert.equal((await get(name)).status,200);
        for (const old of ['concurrent-a','concurrent-b']) assert.equal((await get(token(old))).status,301);
        for (const model of [price,image,variant,initial]) {
            await sequelize.transaction(transaction =>
                model.update({is_active:false},{transaction}));
            assert.equal((await get(name)).status,404);
            await sequelize.transaction(transaction =>
                model.update({is_active:true},{transaction}));
            assert.equal((await get(name)).status,200);
        }
        campaigns=[{id:1,target_type:'all_products',discount_type:'percentage',discount_value:100}];
        assert.equal((await get(name)).status,404);
        campaigns=[];
        const snapshot=await (await get(name)).text();
        assert.match(snapshot,/OutOfStock/);
        stock = 4;
        await generate();
        assert.match(await (await get(name)).text(),/InStock/);
        stock = 0;
        await generate();
        assert.match(await (await get(name)).text(),/OutOfStock/);
    });
    await t.test('explicit retirement, invalid replacements, direct destination and durable history',async()=>{
        for (const id of [initial.public_id,inactive.public_id,randomUUID(),'invalid']) {
            await assert.rejects(retireItem(initial.id,id,1));
        }
        assert.equal((await postRetire('manager',true,other.public_id)).status,200);
        assert.equal((await get(token('original'))).headers.get('location'),'https://southwest.lk/product/'+token('replacement',other));
        assert.ok(!(await generate()).includes(initial.public_id));
        await assert.rejects(retireItem(other.id,initial.public_id,1));

        // A temporarily inactive replacement must not cause a
        // permanent removal response for historical URLs.
        await sequelize.transaction(transaction =>
            other.update({is_active:false},{transaction}));

        for (const historical of [
            token('original'),
            token('replacement-2')
        ]) {
            const response = await get(historical);
            assert.equal(response.status,404);
            assert.equal(response.headers.get('location'),null);
            assert.doesNotMatch(await response.text(),/ld\\+json/);
        }

        await sequelize.transaction(transaction =>
            other.update({is_active:true},{transaction}));

        const restored = await get(token('original'));
        assert.equal(restored.status,301);
        assert.equal(
            restored.headers.get('location'),
            'https://southwest.lk/product/'+token('replacement',other)
        );

        // A successor explicitly approved during a later
        // retirement must become the direct destination.
        const successor = await create('final-successor');
        const successorEligibility = await addEligible(successor);

        await retireItem(other.id,successor.public_id,1);

        for (const historical of [
            token('original'),
            token('replacement-2'),
            token('replacement',other)
        ]) {
            const response = await get(historical);

            assert.equal(response.status,301);
            assert.equal(
                response.headers.get('location'),
                'https://southwest.lk/product/'+token('final-successor',successor)
            );
        }

        assert.equal(
            (await get(token('final-successor',successor))).status,
            200
        );

        // Temporary unavailability at the end of a replacement
        // chain must remain reversible.
        await sequelize.transaction(transaction =>
            successor.update({is_active:false},{transaction}));

        assert.equal((await get(token('original'))).status,404);

        await sequelize.transaction(transaction =>
            successor.update({is_active:true},{transaction}));

        assert.equal((await get(token('original'))).status,301);

        // Temporary price, image and variant eligibility loss.
        for (const model of [
            successorEligibility.price,
            successorEligibility.image,
            successorEligibility.variant
        ]) {
            await model.update({is_active:false});

            const unavailable = await get(token('original'));
            assert.equal(unavailable.status,404);
            assert.equal(unavailable.headers.get('location'),null);

            await model.update({is_active:true});

            const recovered = await get(token('original'));
            assert.equal(recovered.status,301);
            assert.equal(
                recovered.headers.get('location'),
                'https://southwest.lk/product/'+token('final-successor',successor)
            );
        }

        // Only an explicit terminal retirement returns Gone.
        await retireItem(successor.id,null,1);
        for (const id of [token('original'),token('replacement-2'),token('replacement',other)]) {
            const gone=await get(id);
            assert.equal(gone.status,410);
            assert.doesNotMatch(await gone.text(),/ld\+json/);
        }
        await assert.rejects(
            other.destroy(),
            /must be retired/
        );

        await assert.rejects(
            db.Item.destroy({where:{id:other.id}}),
            /must be retired/
        );

        assert.ok(await db.Item.findByPk(other.id));

        // Deliberate fixture-only bypass to verify historical
        // identity remains reserved after physical deletion.
        await other.destroy({hooks:false});
        assert.equal((await get(token('replacement',other))).status,410);
        await assert.rejects(
            sequelize.transaction(transaction =>
                db.Item.create(
                    {...seed('new'),public_id:other.public_id},
                    {transaction}
                )
            ),
            /already has an owner/
        );
        const [historyBeforeRollback] = await sequelize.query(
            `SELECT public_id, slug, created_at
             FROM product_url_history
             ORDER BY public_id, slug`
        );

        const [retirementsBeforeRollback] = await sequelize.query(
            `SELECT public_id, replacement_public_id,
                    retired_by, retired_at
             FROM product_url_retirements
             ORDER BY public_id`
        );

        assert.ok(historyBeforeRollback.length > 0);
        assert.ok(retirementsBeforeRollback.length > 0);

        await assert.rejects(
            migration.down(q),
            /Automatic rollback is disabled/
        );

        const [historyAfterRollback] = await sequelize.query(
            `SELECT public_id, slug, created_at
             FROM product_url_history
             ORDER BY public_id, slug`
        );

        const [retirementsAfterRollback] = await sequelize.query(
            `SELECT public_id, replacement_public_id,
                    retired_by, retired_at
             FROM product_url_retirements
             ORDER BY public_id`
        );

        assert.deepEqual(
            historyAfterRollback,
            historyBeforeRollback
        );

        assert.deepEqual(
            retirementsAfterRollback,
            retirementsBeforeRollback
        );

        const tablesAfterRollback = await q.showAllTables();

        assert.ok(
            tablesAfterRollback.includes(
                'product_url_lifecycle_lock'
            )
        );

        assert.equal(
            (await get(token('replacement',other))).status,
            410
        );
    });
    await t.test('corrupted replacement relationships fail safely',async()=>{
        const first = await create('cycle-first');
        const second = await create('cycle-second');

        await addEligible(first);
        await addEligible(second);

        await retireItem(first.id,second.public_id,1);
        await retireItem(second.id,null,1);

        // Deliberately corrupt disposable fixture data.
        // This is not a supported production mutation.
        await sequelize.query(
            'UPDATE product_url_retirements SET replacement_public_id=:target WHERE public_id=:source',
            {
                replacements:{
                    target:first.public_id,
                    source:second.public_id
                }
            }
        );

        try {
            await assert.rejects(
                resolveToken(token('cycle-first',first)),
                /Invalid product replacement chain/
            );

            const response = await get(token('cycle-first',first));

            assert.equal(response.status,503);
            assert.equal(response.headers.get('location'),null);

        } finally {
            await sequelize.query(
                'UPDATE product_url_retirements SET replacement_public_id=NULL WHERE public_id=:source',
                {replacements:{source:second.public_id}}
            );
        }

        assert.equal(
            (await get(token('cycle-first',first))).status,
            410
        );

        // Missing replacement record.
        await sequelize.query(
            'UPDATE product_url_retirements SET replacement_public_id=:target WHERE public_id=:source',
            {
                replacements:{
                    target:randomUUID(),
                    source:second.public_id
                }
            }
        );

        try {
            await assert.rejects(
                resolveToken(token('cycle-first',first)),
                /Product replacement record is missing/
            );

            const response = await get(token('cycle-first',first));

            assert.equal(response.status,503);
            assert.equal(response.headers.get('location'),null);

        } finally {
            await sequelize.query(
                'UPDATE product_url_retirements SET replacement_public_id=NULL WHERE public_id=:source',
                {replacements:{source:second.public_id}}
            );
        }

        // Exercise the maximum replacement lookup depth.
        const chain = [];

        for (let n=0;n<34;n++) {
            const product = await create('depth-fixture-'+n);
            await addEligible(product);
            chain.push(product);
        }

        for (let n=0;n<32;n++) {
            await retireItem(chain[n].id,chain[n+1].public_id,1);
        }

        // Supported retirement must reject the 33rd relationship.
        await assert.rejects(
            retireItem(chain[32].id,chain[33].public_id,1),
            error => error.status === 409 &&
                /maximum product replacement depth/.test(error.message)
        );

        await chain[32].reload();
        assert.equal(chain[32].is_active,true);

        const [blockedRows] = await sequelize.query(
            'SELECT public_id FROM product_url_retirements WHERE public_id=:id',
            {replacements:{id:chain[32].public_id}}
        );

        assert.equal(blockedRows.length,0);

        const valid = await resolveToken(
            token('depth-fixture-0',chain[0])
        );

        assert.equal(valid.status,301);
        assert.equal(
            valid.path,
            '/product/'+token('depth-fixture-32',chain[32])
        );

        // Bypass the service only to simulate corrupted legacy data.
        await sequelize.query(
            `INSERT INTO product_url_retirements
             (public_id,replacement_public_id,retired_by,retired_at)
             VALUES (:source,:target,1,CURRENT_TIMESTAMP)`,
            {
                replacements:{
                    source:chain[32].public_id,
                    target:chain[33].public_id
                }
            }
        );

        const withinLimit = await resolveToken(
            token('depth-fixture-1',chain[1])
        );

        assert.equal(withinLimit.status,301);
        assert.equal(
            withinLimit.path,
            '/product/'+token('depth-fixture-33',chain[33])
        );

        await assert.rejects(
            resolveToken(token('depth-fixture-0',chain[0])),
            /Invalid product replacement chain/
        );

        const response = await get(
            token('depth-fixture-0',chain[0])
        );

        assert.equal(response.status,503);
        assert.equal(response.headers.get('location'),null);
    });

    await t.test('concurrent retirements preserve graph depth',async()=>{
        const chain = [];

        for (let n=0;n<34;n++) {
            const product = await create('concurrent-depth-'+n);
            await addEligible(product);
            chain.push(product);
        }

        for (let n=0;n<31;n++) {
            await retireItem(
                chain[n].id,
                chain[n+1].public_id,
                1
            );
        }

        const outcomes = await Promise.allSettled([
            retireItem(chain[31].id,chain[32].public_id,1),
            retireItem(chain[32].id,chain[33].public_id,1)
        ]);

        assert.equal(
            outcomes.filter(result => result.status === 'fulfilled').length,
            1
        );

        const rejected = outcomes.find(
            result => result.status === 'rejected'
        );

        assert.equal(rejected.reason.status,409);

        const response = await resolveToken(
            token('concurrent-depth-0',chain[0])
        );

        assert.equal(response.status,301);

        const allowed = [
            '/product/'+token('concurrent-depth-31',chain[31]),
            '/product/'+token('concurrent-depth-32',chain[32])
        ];

        assert.ok(allowed.includes(response.path));

        // Verify the shared lock is released after rejection.
        const independent = await create('independent-retirement');
        await addEligible(independent);

        await retireItem(independent.id,null,1);

        assert.equal(
            (await resolveToken(
                token('independent-retirement',independent)
            )).status,
            410
        );
    });

    await t.test('indexed URL resolution at representative catalog sizes',async()=>{
        const current=await create('benchmark-active');
        await addEligible(current);
        let inserted=0;
        for (const size of [228,1000,5000]) {
            const data=Array.from({length:size-inserted},(_,n)=>seed('bench-'+(inserted+n)));
            // Synthetic benchmark population only.
            // The migration below backfills URL history.
            await db.Item.bulkCreate(data,{hooks:false});
            await migration.up(q,DataTypes);
            inserted=size;
            const start=performance.now();
            for(let n=0;n<30;n++) assert.equal((await resolveToken(token('original'))).status,410);
            const retiredMs=(performance.now()-start)/30;
            const httpStart=performance.now();
            for(let n=0;n<30;n++) {
                const response=await get(token('benchmark-active',current));
                assert.equal(response.status,200);
                await response.text();
            }
            t.diagnostic(size+' additional products, mean retired lookup '+retiredMs.toFixed(2)+
                ' ms, mean canonical HTTP '+((performance.now()-httpStart)/30).toFixed(2)+' ms');
        }
    });
});
