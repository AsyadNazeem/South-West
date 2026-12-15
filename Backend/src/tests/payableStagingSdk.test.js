'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { createPayableSdkService } = require('../services/payableSdkService');
const { verifyStagingDatabaseIdentity } = require('../config/stagingDatabaseIdentity');
const { createGatewayPaymentEvidence } = require('../services/gatewayPaymentEvidenceService');
const { createGatewayOrchestration } = require('../services/gatewayOrchestrationService');
const { createGatewaySettlement } = require('../services/gatewaySettlementService');
const { createGatewayFinancialGuard, evaluateGatewayFinancialState } = require('../services/gatewayFinancialGuard');
const { createGatewayRouters } = require('../services/gatewayRouterFactory');

const customer = 'https://staging.southwest.lk';
const api = 'https://api-staging.southwest.lk';
const provider = 'https://sandboxipgpayment.payable.lk';
const env = {
    APP_ENV: 'staging', NODE_ENV: 'production', DB_NAME: 'southwes_staging', DB_USER: 'southwes_stgapp',
    DB_HOST: 'localhost', DB_PORT: '3306', PAYABLE_STAGING_SDK_ENABLED: 'true', PAYABLE_ENABLED: 'true',
    PAYABLE_APPLICATION_ENABLED: 'true', PAYABLE_SDK_ENABLED: 'true', PAYABLE_SANDBOX_CHECKOUT_ENABLED: 'true',
    PAYABLE_ENVIRONMENT: 'sandbox', PAYABLE_LIVE_ENABLED: 'false', SANDBOX_DISABLE_EMAILS: 'true',
    PAYABLE_ADMIN_ENABLED: 'false', PAYABLE_TEST_ACTUAL_SETTLEMENT: 'false', LOCAL_CARD_PREVIEW: 'false',
    CUSTOMER_APP_URL: customer, PUBLIC_API_URL: api, PAYABLE_ORIGIN_DOMAIN: customer,
    PAYABLE_RETURN_URL: customer + '/payment-result', PAYABLE_LOGO_URL: customer + '/SWLogo.png',
    PAYABLE_WEBHOOK_URL: api + '/api/gateway/webhooks/payment', PAYABLE_SANDBOX_CALLBACK_ORIGIN: customer,
    PAYABLE_BASE_URL: provider, PAYABLE_CURRENCY: 'LKR', PAYABLE_MERCHANT_KEY: 'fixture-merchant',
    PAYABLE_MERCHANT_TOKEN: 'fixture-token', PAYABLE_SANDBOX_SETTLEMENT_ENABLED: 'true'
};
const input = {
    invoiceId: 'I'.repeat(20), amount: '9999999999999.99', logoUrl: env.PAYABLE_LOGO_URL,
    orderDescription: 'Synthetic order', customerFirstName: 'Example', customerLastName: 'Buyer',
    customerMobilePhone: '0000000000', customerEmail: 'buyer@example.invalid',
    billingAddressStreet: 'Fixture street', billingAddressCity: 'Fixture city',
    billingAddressCountry: 'LK', billingAddressPostcodeZip: '00000'
};
const sha = value => createHash('sha512').update(value).digest('hex').toUpperCase();
const page = provider + '/ipg/sandbox/?uid=fixture';
const body = { status: 'PENDING', uid: 'fixture', statusIndicator: 'indicator', paymentPage: page };
const service = transport => createPayableSdkService({ env, fetchImpl: transport });

test('SDK posts the exact LKR amount and invoice signature to the sandbox', async () => {
    const session = await service(async (url, options) => {
        assert.equal(url, provider + '/ipg/sandbox');
        assert.equal(options.redirect, 'error');
        assert.ok(options.signal instanceof AbortSignal);
        const payload = JSON.parse(options.body);
        assert.equal(payload.webhookUrl, env.PAYABLE_WEBHOOK_URL);
        assert.equal(payload.returnUrl, env.PAYABLE_RETURN_URL);
        assert.equal(payload.checkValue, sha([env.PAYABLE_MERCHANT_KEY,input.invoiceId,input.amount,'LKR',sha(env.PAYABLE_MERCHANT_TOKEN)].join('|')));
        assert.ok(!options.body.includes(env.PAYABLE_MERCHANT_TOKEN));
        return { ok: true, json: async () => body };
    }).createSession(input);
    assert.equal(session.paymentPage,page);
});
for (const [field,value] of [
    ['invoiceId','x'.repeat(21)], ['invoiceId',''], ['amount','0.00'], ['amount','-1.00'],
    ['amount','1.005'], ['amount',1.23], ['logoUrl',env.PAYABLE_LOGO_URL+'?x=1'],
    ['customerEmail','missing-at-sign'], ['customerMobilePhone',' '], ['billingAddressCity',''],
    ['billingAddressCountry','US']
]) test('rejects invalid ' + field + ' before transport ' + JSON.stringify(value), async () => {
    let calls = 0;
    await assert.rejects(service(() => { calls++; }).createSession({ ...input,[field]:value }));
    assert.equal(calls,0);
});
for (const [label, response] of [
    ['HTTP failure',{ok:false,status:401}], ['redirect',{ok:true,redirected:true}],
    ['malformed JSON',{ok:true,json:async()=>{throw Error('fixture');}}],
    ...[null,{...body,status:'SUCCESS'},{...body,uid:'other'}, {...body,statusIndicator:''},
        ...[page+'&uid=fixture',page+'&extra=1',page+'#fragment',page.replace('/sandbox/','/live/'),
            page.replace('https://','https://user@'),page.replace(provider,'https://example.invalid')].map(paymentPage=>({...body,paymentPage}))
    ].map((data,i)=>['invalid response '+i,{ok:true,json:async()=>data}])
]) test(label, async () => { await assert.rejects(service(async()=>response).createSession(input)); });
for (const name of ['AbortError','TypeError']) test('redacts '+name, async () => {
    await assert.rejects(service(async()=>{throw Object.assign(Error('private upstream detail'),{name});}).createSession(input), { message:'PAYABLE_TRANSPORT_FAILED' });
});

function connection(overrides = {}) {
    const db = {
        options:{dialect:'mysql',host:'localhost',port:3306},
        config:{database:env.DB_NAME,username:env.DB_USER,host:'localhost',port:3306},
        transaction: async callback => callback({sequelize:db,LOCK:{UPDATE:'UPDATE'}}),
        queries:[],
        async query(sql,options) {
            this.queries.push({sql,transaction:options.transaction});
            if (sql.includes('CURRENT_USER()')) return [{database_name:env.DB_NAME,
                authenticated_user:'southwes_stgapp@localhost',server_port:3306,...overrides}];
        }
    };
    return db;
}
function notification() {
    const fields=[env.PAYABLE_MERCHANT_KEY,'order','transaction','12.01','LKR','invoice','1'];
    return {merchantKey:fields[0],payableOrderId:fields[1],payableTransactionId:fields[2],
        payableAmount:fields[3],payableCurrency:fields[4],invoiceNo:fields[5],statusCode:fields[6],
        checkValue:sha([...fields,sha(env.PAYABLE_MERCHANT_TOKEN)].join('|'))};
}
test('verified evidence insert uses the same transaction as the identity check', async () => {
    const db=connection();
    const evidence=createGatewayPaymentEvidence({sequelize:db,env});
    await evidence.ingest(notification());
    assert.equal(db.queries.length,2);
    assert.ok(db.queries[0].transaction);
    assert.equal(db.queries[1].transaction,db.queries[0].transaction);
    assert.match(db.queries[1].sql,/INSERT INTO gateway_payment_evidence/);
});
test('rejects wrong database, user, signature, foreign transaction and failed query before writing', async () => {
    for (const overrides of [{database_name:'southwes_prod'},{authenticated_user:'southwes_app@localhost'},{server_port:3307}]) {
        const db=connection(overrides);
        await assert.rejects(createGatewayPaymentEvidence({sequelize:db,env}).ingest(notification()),/IDENTITY_MISMATCH/);
        assert.equal(db.queries.length,1);
    }
    const db=connection();
    await assert.rejects(verifyStagingDatabaseIdentity(db,env,{sequelize:connection()}),/CONNECTION_NOT_AUTHORIZED/);
    await assert.rejects(createGatewayPaymentEvidence({sequelize:db,env}).ingest({...notification(),checkValue:''}),/signature/);
    assert.equal(db.queries.length,0);
    db.query=async sql=>{assert.match(sql,/CURRENT_USER/);throw Error('identity unavailable');};
    await assert.rejects(createGatewayPaymentEvidence({sequelize:db,env}).ingest(notification()),/identity unavailable/);
});
test('wrong actual database blocks reservation and provider dispatch', async () => {
    const sequelize=connection({database_name:'southwes_prod'});
    let calls=0;
    const service=createGatewayOrchestration({models:{sequelize},env,fetchImpl:()=>{calls++;}});
    await assert.rejects(service.createSession({paymentId:1,customerDetails:input}),/IDENTITY_MISMATCH/);
    assert.equal(calls,0);
    assert.equal(sequelize.queries.length,1);
});
test('settlement disabled stops before any SQL', async () => {
    const sequelize=connection();
    const service=createGatewaySettlement({models:{sequelize},env:{...env,PAYABLE_SANDBOX_SETTLEMENT_ENABLED:'false'}});
    await assert.rejects(service.settle('a'.repeat(64)),/SETTLEMENT_DISABLED/);
    assert.equal(sequelize.queries.length,0);
});
test('only a verified staging guard transaction can authorize confirmed SDK fulfillment', async t => {
    const saved={};
    for(const [name,value] of Object.entries(env)) { saved[name]=process.env[name]; process.env[name]=value; }
    t.after(()=>{for(const [name,value] of Object.entries(saved)) { if(value===undefined) delete process.env[name]; else process.env[name]=value; }});
    const db=connection();
    const state={operation:'fulfill',order:{id:1,order_type:'online',payment_status:'paid',total_amount:'12.01'},
        payments:[{id:2,order_id:1,payment_method:'card',payment_status:'paid',amount:'12.01',transaction_reference:'ref'}],
        attempts:[{id:3,order_id:1,payment_id:2,provider:'payable',environment:'sandbox',provenance:'payable_sdk_sandbox',
            currency:'LKR',expected_amount:'12.01',status:'confirmed',provider_order_id:'order',provider_transaction_id:'ref'}],refunds:[]};
    assert.equal(evaluateGatewayFinancialState(state,true).allowed,false);
    const guard=createGatewayFinancialGuard({models:{sequelize:db,Payment:{findAll:async()=>state.payments},
        GatewayPaymentAttempt:{findAll:async()=>state.attempts},GatewayRefund:{findAll:async()=>[]}}});
    const inspect=()=>db.transaction(transaction=>guard.inspect({...state,transaction}));
    assert.equal((await inspect()).allowed,true);
    state.attempts[0].provenance='synthetic_test';
    assert.equal((await inspect()).allowed,false);
    db.config.username='southwes_app';
    await assert.rejects(inspect(),/CONNECTION_NOT_AUTHORIZED/);
});
test('only the authorized SDK can enable customer routing on staging', () => {
    const options={models:{sequelize:connection()},customerAuth(){},testTransport(){throw Error('Unexpected network call');}};
    for (const [overrides,enabled] of [[{},true],[{PAYABLE_ADMIN_ENABLED:'true'},false],[{PAYABLE_STAGING_SDK_ENABLED:'false'},false]]) {
        const routers=createGatewayRouters({...options,env:{...env,...overrides}});
        assert.equal(routers.customerEnabled,enabled);
        assert.equal(routers.adminEnabled,false);
    }
});

test('staging availability, quotation and checkout share the authorized card gate', () => {
    const { isPaymentMethodEnabled, isPaymentQuoteEnabled } = require('../config/paymentAvailability');
    for (const [settings, enabled] of [
        [env, true],
        [{ ...env, PAYABLE_SANDBOX_SETTLEMENT_ENABLED: 'false' }, true],
        [{ ...env, PAYABLE_STAGING_SDK_ENABLED: 'false' }, false],
        [{ ...env, PAYABLE_LIVE_ENABLED: 'true' }, false]
    ]) {
        assert.equal(isPaymentQuoteEnabled('card', settings), enabled);
        assert.equal(isPaymentMethodEnabled('card', settings), enabled);
        assert.equal(isPaymentQuoteEnabled('cod', settings), true);
        assert.equal(isPaymentMethodEnabled('cod', settings), true);
        assert.equal(isPaymentQuoteEnabled('wire-transfer', settings), false);
    }
});

test('explicit local quotations price cards without authorizing a checkout or crossing staging boundaries', () => {
    const { isPaymentMethodEnabled, isPaymentQuoteEnabled } = require('../config/paymentAvailability');
    const local = {
        APP_ENV: 'development', NODE_ENV: 'development', DB_HOST: '127.0.0.1',
        DB_NAME: 'south_west', DB_PORT: '3306', LOCAL_CARD_QUOTATIONS_ENABLED: 'true',
        PAYABLE_ENABLED: 'false'
    };
    assert.equal(isPaymentQuoteEnabled('card', local), true);
    assert.equal(isPaymentMethodEnabled('card', local), false);
    assert.equal(isPaymentQuoteEnabled('cod', local), true);
    for (const overrides of [
        { DB_NAME: 'southwes_prod' }, { DB_PORT: '3307' }, { DB_HOST: 'database.example.invalid' },
        { APP_ENV: 'staging' }, { NODE_ENV: 'production' }, { LOCAL_CARD_QUOTATIONS_ENABLED: 'false' }
    ]) assert.equal(isPaymentQuoteEnabled('card', { ...local, ...overrides }), false);
});
