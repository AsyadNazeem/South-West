'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');

const {Sequelize,DataTypes}=require('sequelize');
const mysql=require('mysql2/promise');

const migration=require(
    '../migrations/20261206100000-add-shipping-weight-verification'
);

test(
    'weight migration preserves all legacy measurements and supports exact updates',
    {
        skip:!process.env.EXACT_WEIGHT_TEST_SOCKET
    },
    async t=>{
        const socketPath=process.env.EXACT_WEIGHT_TEST_SOCKET;

        assert.match(
            socketPath,
            /^\/tmp\/sw-exact-weight-db\.[^/]+\/mysql\.sock$/
        );

        const admin=await mysql.createConnection({
            user:'root',
            socketPath
        });

        const database='sw_exact_weight_fixture';

        await admin.query(
            'CREATE DATABASE '+database
        );

        const db=new Sequelize(
            database,'root','',
            {
                dialect:'mysql',
                logging:false,
                dialectOptions:{socketPath}
            }
        );

        t.after(async()=>{
            await db.close();

            await admin.query(
                'DROP DATABASE '+database
            );

            await admin.end();
        });

        const q=db.getQueryInterface();

        await q.createTable('items',{
            id:{
                type:DataTypes.INTEGER,
                primaryKey:true,
                autoIncrement:true
            },
            shipping_weight:{
                type:DataTypes.DECIMAL(10,3),
                allowNull:true
            },
            shipping_weight_unit:{
                type:DataTypes.ENUM('kg','g'),
                allowNull:true
            }
        });

        await q.bulkInsert('items',[
            {
                shipping_weight:'0.900',
                shipping_weight_unit:'kg'
            },
            {
                shipping_weight:'0.500',
                shipping_weight_unit:'kg'
            },
            {
                shipping_weight:'2.500',
                shipping_weight_unit:'kg'
            },
            {
                shipping_weight:'0.005',
                shipping_weight_unit:'kg'
            },
            {
                shipping_weight:'500.000',
                shipping_weight_unit:'g'
            },
            {
                shipping_weight:null,
                shipping_weight_unit:null
            }
        ]);

        async function measurements(){
            const [rows]=await db.query(
                'SELECT id,shipping_weight,shipping_weight_unit '+
                'FROM items ORDER BY id'
            );

            return rows;
        }

        const before=await measurements();

        await migration.up(q,DataTypes);
        await migration.up(q,DataTypes);

        assert.deepEqual(await measurements(),before);

        const [flags]=await db.query(
            'SELECT shipping_weight_verified FROM items'
        );

        assert.equal(flags.length,6);

        assert.ok(flags.every(
            row=>Number(row.shipping_weight_verified)===0
        ));

        console.log(
            'PASS: Existing weights and units preserved'
        );

        console.log(
            'PASS: Legacy values remain unverified'
        );

        await q.bulkUpdate(
            'items',
            {
                shipping_weight:'450.000',
                shipping_weight_unit:'g',
                shipping_weight_verified:true
            },
            {id:1}
        );

        await q.bulkUpdate(
            'items',
            {
                shipping_weight:'0.125',
                shipping_weight_unit:'kg',
                shipping_weight_verified:true
            },
            {id:2}
        );

        const [updated]=await db.query(
            'SELECT * FROM items ORDER BY id'
        );

        assert.equal(
            Number(updated[0].shipping_weight),450
        );

        assert.equal(
            updated[0].shipping_weight_unit,'g'
        );

        assert.equal(
            Number(updated[0].shipping_weight_verified),1
        );

        assert.equal(
            Number(updated[1].shipping_weight),0.125
        );

        assert.equal(
            updated[1].shipping_weight_unit,'kg'
        );

        assert.equal(
            Number(updated[1].shipping_weight_verified),1
        );

        const afterUpdate=await measurements();

        assert.deepEqual(
            afterUpdate.slice(2),
            before.slice(2)
        );

        console.log(
            'PASS: Explicit updates preserve untouched products'
        );

        await migration.down(q);

        assert.deepEqual(
            await measurements(),
            afterUpdate
        );

        console.log(
            'PASS: Rollback preserves numeric measurements'
        );

        await migration.up(q,DataTypes);

        assert.deepEqual(
            await measurements(),
            afterUpdate
        );

        console.log(
            'PASS: Migration reapplication preserves exact weights'
        );
    }
);
