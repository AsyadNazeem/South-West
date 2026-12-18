const assert = require('node:assert/strict');
const test = require('node:test');
const proxyquire = require('proxyquire').noCallThru();
const { records } = require('../data/sri-lanka-postcodes');
const { phoneError, postalError, validSriLankanPhone } = require('../utils/sriLankanAddress');

test('the directory preserves all reviewed codes and leading zeros', () => {
    assert.equal(records.length, 2111);
    assert.equal(new Set(records.map(row => row.code)).size, records.length);
    assert.ok(records.every(row => /^[0-9]{5}$/.test(row.code) && row.locality.trim()));
    assert.deepEqual(records.find(row => row.code === '00800'), { code: '00800', locality: 'Borella' });
    for (const code of ['00800', '20000']) assert.equal(postalError(code), '');
    assert.match(postalError('99999'), /could not be found/);
    for (const code of ['800', 800, '008000', '00a00', '00-00', '00800\n', null]) {
        assert.match(postalError(code), /five-digit/);
    }
});

test('backend and customer forms agree on Sri Lankan mobile and landline formats', async () => {
    const front = await import('../../../Frontend/Customer/src/utils/sriLankanAddress.js');
    for (const value of ['0771234567', '0112345678', '+94771234567', '+94 (11) 234-5678', '077 123 4567']) {
        assert.equal(validSriLankanPhone(value), true, value);
        assert.equal(front.validSriLankanPhone(value), true, value);
    }
    for (const value of ['+12025550123', '07123', '0761234abc', '0771234567 x123', '0771234567#12', '0991234567', '']) {
        assert.equal(validSriLankanPhone(value), false, value);
        assert.equal(front.validSriLankanPhone(value), false, value);
    }
});

test('saved address create and patch reject direct invalid payloads and allow correction', async () => {
    const legacy = { id: 5, customer_id: 1, phone: '123', postal_code: null };
    legacy.update = async patch => Object.assign(legacy, patch);
    let created;
    const controller = proxyquire('../controllers/customerAddressController', {
        '../models': {
            Customer: { findByPk: async () => ({ id: 1 }) },
            CustomerAddress: {
                count: async () => 1,
                findOne: async () => legacy,
                create: async data => (created = { id: 6, ...data })
            },
            DeliveryDistrict: { findOne: async () => ({ id: 2 }) },
            DeliveryArea: { findOne: async () => ({ id: 3 }) },
            sequelize: { transaction: async fn => fn({ LOCK: { UPDATE: true } }) }
        },
        '../services/auditLogService': { recordAuditLog: async () => {} }
    });
    const shipping = {
        recipient_name: 'Fixture Customer', address_line_1: 'Fixture Road', city: 'Borella',
        district_id: 2, area_id: 3, phone: '0771234567', postal_code: '00800'
    };
    const call = async (handler, body) => {
        const res = {
            status(code) { this.code = code; return this; },
            json(value) { this.body = value; return this; }
        };
        await handler({ customer: { id: 1 }, params: { addressId: '5' }, body }, res);
        return res;
    };

    assert.equal((await call(controller.createAddress, { ...shipping, phone: '+12025550123' })).body.message, phoneError);
    assert.equal((await call(controller.createAddress, { ...shipping, postal_code: '99999' })).code, 400);
    assert.equal(created, undefined);
    assert.equal((await call(controller.createAddress, { ...shipping, address_type: 'billing' })).code, 201);
    assert.equal(created.postal_code, '00800');
    assert.equal((await call(controller.updateAddress, { city: 'Borella' })).code, 400);
    assert.equal(legacy.phone, '123');
    assert.equal((await call(controller.updateAddress, { phone: '0112345678', postal_code: '00800' })).code, 200);
    assert.equal((await call(controller.updateAddress, { city: 'Borella' })).code, 200);
    assert.equal((await call(controller.updateAddress, { postal_code: null })).code, 400);
    assert.equal(legacy.postal_code, '00800');
});

test('postcode lookup returns bounded public results and distinguishes absent and malformed codes', () => {
    const router = require('../routes/postcodeRoutes');
    const handle = router.stack.find(layer => layer.route).route.stack[0].handle;
    function lookup(query) {
        const res = {
            code: 200,
            status(code) { this.code = code; return this; },
            json(value) { this.body = value; return this; }
        };
        handle({ query }, res);
        return res;
    }
    assert.deepEqual(lookup({ code: '00800' }).body.results, [{ code: '00800', locality: 'Borella' }]);
    assert.equal(lookup({ code: '00000' }).code, 404);
    assert.equal(lookup({ code: ['00800', '00500'] }).code, 400);
    assert.equal(lookup({ code: '800' }).code, 400);
    assert.equal(lookup({ q: '!' }).code, 400);
    assert.ok(lookup({ q: '00' }).body.results.every(row => row.code.startsWith('00')));
    assert.ok(lookup({ q: 'borella' }).body.results.some(row => row.code === '00800'));
    assert.equal(lookup({ q: 'ga' }).body.results.length, 20);
    assert.deepEqual(lookup({ q: 'zzzzzz' }).body.results, []);
});
