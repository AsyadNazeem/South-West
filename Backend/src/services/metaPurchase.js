'use strict';

const { randomUUID, createHash, createHmac } = require('node:crypto');
const { isIP } = require('node:net');
const { rateLimit } = require('express-rate-limit');
const { QueryTypes } = require('sequelize');

const grantPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}:(\d{13})$/i;
const grantLifetime = 24 * 60 * 60 * 1000;

const consentLifetime = 30 * grantLifetime;

function grantExpiry(grant, now = Date.now()) {
    const match = typeof grant === 'string' && grantPattern.exec(grant);
    if (!match) return null;
    const issued = Number(match[1]);
    return issued <= now + 60000 && issued + consentLifetime > now
        ? new Date(issued + consentLifetime) : null;
}

async function changeGrant(db, grant, accepted, now = Date.now()) {
    const limit = grantExpiry(grant, now);
    if (!limit) return null;
    const expiry = new Date(Math.min(now + grantLifetime, Number(limit)));
    if (!accepted) {
        await query(db, `INSERT INTO meta_advertising_grants (grant_id, expires_at, revoked)
            VALUES (:grant, :limit, TRUE)
            ON DUPLICATE KEY UPDATE revoked=TRUE, expires_at=:limit`, { grant, limit });
        await query(db, `UPDATE meta_purchase_outbox SET finished=TRUE,payload=NULL
            WHERE grant_id=:grant AND finished=FALSE`, { grant });
        return expiry;
    }

    // Only recent credentials may create a row. An existing row can be
    // extended only while it is still valid and has never been revoked.
    const issued = Number(grant.split(':')[1]);
    if (issued + grantLifetime > now) {
        await query(db, `INSERT INTO meta_advertising_grants (grant_id, expires_at, revoked)
            VALUES (:grant, :expiry, FALSE) ON DUPLICATE KEY UPDATE grant_id=grant_id`, { grant, expiry });
    }
    await query(db, `UPDATE meta_advertising_grants SET expires_at=GREATEST(expires_at,:expiry)
        WHERE grant_id=:grant AND revoked=FALSE AND expires_at>NOW(3)`, { grant, expiry });
    const [row] = await query(db, `SELECT expires_at FROM meta_advertising_grants
        WHERE grant_id=:grant AND revoked=FALSE AND expires_at>NOW(3)`, { grant }, QueryTypes.SELECT);
    return row ? new Date(row.expires_at) : null;
}
const storefront = 'https://southwest.lk';

function clientAddress(req, proxyIp) {
    const normalize = value => typeof value === 'string' ? value.replace(/^::ffff:/i, '') : '';
    if (!isIP(proxyIp || '') || normalize(req.socket?.remoteAddress) !== normalize(proxyIp)) return null;
    const forwarded = req.get('x-forwarded-for');
    return typeof forwarded === 'string' && isIP(forwarded.trim()) ? forwarded.trim() : null;
}

const externalGrantPattern =
    /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}:\d{13}$/;

function externalId(grant) {
    if (
        typeof grant !== 'string' ||
        !externalGrantPattern.test(grant)
    ) return null;

    return createHash('sha256')
        .update('southwest-meta-external-id-v1:' + grant)
        .digest('hex');
}

function policyAcceptsGrant(policy, grant) {
    if (typeof grant !== 'string') return false;

    if (policy === 'external_id_ua') {
        return Boolean(externalId(grant));
    }

    return policy === 'ip_ua' &&
        !externalGrantPattern.test(grant.toLowerCase());
}

function validUserAgent(ua) {
    return typeof ua === 'string' &&
        /^[ -~]{1,512}$/.test(ua);
}

function matchingUserData(req, proxyIp, policy, grant) {
    const ua = req.get('user-agent');

    if (!validUserAgent(ua)) return null;

    if (policy === 'external_id_ua') {
        const id = externalId(grant);

        if (!id || !grantExpiry(grant)) return null;

        return {
            external_id: [id],
            client_user_agent: ua
        };
    }

    if (policy !== 'ip_ua') return null;

    const ip = clientAddress(req, proxyIp);

    if (!isIP(ip || '')) return null;

    return {
        client_ip_address: ip,
        client_user_agent: ua
    };
}

function matchingDataAllowed(data, policy, grant) {
    if (
        !data ||
        !validUserAgent(data.client_user_agent) ||
        !policyAcceptsGrant(policy, grant)
    ) return false;

    const keys = Object.keys(data).sort().join(',');

    if (policy === 'external_id_ua') {
        return keys === 'client_user_agent,external_id' &&
            Array.isArray(data.external_id) &&
            data.external_id.length === 1 &&
            data.external_id[0] === externalId(grant);
    }

    return keys === 'client_ip_address,client_user_agent' &&
        Boolean(isIP(data.client_ip_address || ''));
}

function configuration(env = process.env) {
    if (env.NODE_ENV !== 'production' || env.APP_ENV !== 'production' ||
        env.META_CAPI_ENABLED !== 'true' ||
        !['ip_ua', 'external_id_ua'].includes(env.META_CAPI_MATCHING_POLICY) ||
        (env.META_CAPI_MATCHING_POLICY === 'ip_ua' &&
            !isIP(env.META_CAPI_TRUSTED_PROXY_IP || '')) ||
        !/^\d{5,30}$/.test(env.META_PIXEL_ID || '') ||
        !/^v(?:25|26)\.0$/.test(env.META_GRAPH_API_VERSION || '') ||
        !/^[A-Za-z0-9_-]{20,2048}$/.test(env.META_CAPI_ACCESS_TOKEN || '') ||
        (env.META_CAPI_TEST_EVENT_CODE && !/^[A-Za-z0-9_-]{1,80}$/.test(env.META_CAPI_TEST_EVENT_CODE))) return null;
    return { pixel: env.META_PIXEL_ID, version: env.META_GRAPH_API_VERSION,
        token: env.META_CAPI_ACCESS_TOKEN,
        matchingPolicy: env.META_CAPI_MATCHING_POLICY,
        testCode: env.META_CAPI_TEST_EVENT_CODE };
}

const query = (db, sql, replacements = {}, type) => db.query(sql, { replacements, type, logging: false });

function consentRoutes(app, db) {
    app.post('/api/meta-advertising-consent', rateLimit({ windowMs: 60000, limit: 30 }), async (req, res) => {
        if (req.get('origin') !== storefront) return res.sendStatus(404);
        const { grant, accepted } = req.body || {};
        const expiry = grantExpiry(grant);
        if (!expiry || typeof accepted !== 'boolean') return res.sendStatus(400);
        if (accepted) {
            const config = configuration();

            if (!config) return res.sendStatus(404);

            if (!policyAcceptsGrant(config.matchingPolicy, grant)) {
                return res.sendStatus(409);
            }
        }
        try {
            const expiry = await changeGrant(db, grant, accepted);
            if (!accepted) return res.sendStatus(204);
            return expiry ? res.json({ expiresAt: expiry.toISOString() }) : res.sendStatus(409);
        } catch {
            return res.sendStatus(503);
        }
    });
}

function purchasePayload(
    order, products, combos, req, proxyIp,
    policy = 'ip_ua', grant
) {
    const contents = [
        ...products.map(line => ({
            id: `sw-v-${line.variantId}`, quantity: Number(line.quantity),
            item_price: Number((Number(line.lineTotal) / Number(line.quantity)).toFixed(2))
        })),
        ...(combos?.groups || []).map(line => ({
            id: `combo-${line.sku}`, quantity: Number(line.quantity), item_price: Number(line.unit_price)
        }))
    ];
    const value = Number(order.total_amount);
    const userData = matchingUserData(
        req, proxyIp, policy, grant
    );

    if (!userData ||
        order.total_amount == null || !Number.isFinite(value) || value < 0 || !contents.length ||
        contents.some(line => !/^(sw-v-[1-9]\d{0,19}|combo-[A-Za-z0-9][A-Za-z0-9._-]{0,99})$/.test(line.id) ||
            !Number.isSafeInteger(line.quantity) || line.quantity <= 0 ||
            !Number.isFinite(line.item_price) || line.item_price < 0)) return null;
    return {
        user_data: userData,
        custom_data: { currency: 'LKR', value, contents, content_type: 'product',
            content_ids: contents.map(line => line.id),
            num_items: contents.reduce((sum, line) => sum + line.quantity, 0) }
    };
}

async function enqueuePurchase(db, req, order, method, products, combos, env = process.env) {
    const config = configuration(env);

    if (!config || !['cash', 'card'].includes(method) ||
        req.get('origin') !== storefront) return undefined;

    const grant = req.get('x-meta-advertising-grant');

    if (!grantExpiry(grant) ||
        !policyAcceptsGrant(config.matchingPolicy, grant)) {
        return undefined;
    }

    const payload = purchasePayload(
        order, products, combos, req,
        env.META_CAPI_TRUSTED_PROXY_IP,
        config.matchingPolicy, grant
    );
    if (!payload) return undefined;

    const secret = env.META_CAPI_EVENT_ID_SECRET;
    if (!/^[a-f0-9]{64}$/.test(secret || '')) return undefined;

    const digest = createHmac('sha256', secret)
        .update('southwest-meta-purchase-v1:' + String(order.id))
        .digest('hex');

    const eventId = [
        digest.slice(0, 8),
        digest.slice(8, 12),
        '8' + digest.slice(13, 16),
        'a' + digest.slice(17, 20),
        digest.slice(20, 32)
    ].join('-');
    // Called after checkout commits. A separate connection cannot poison
    // the commerce transaction, even when MySQL rolls back a deadlock victim.
    const write = db.query(`INSERT INTO meta_purchase_outbox
        (order_id,event_id,grant_id,method,payload)
        SELECT :orderId,:eventId,grant_id,:method,:payload FROM meta_advertising_grants
        WHERE grant_id=:grant AND revoked=FALSE AND expires_at>NOW(3)`, {
        replacements: { orderId: String(order.id), eventId, grant, method, payload: JSON.stringify(payload) },
        transaction: null, type: QueryTypes.INSERT, logging: false
    });
    let timer;
    try {
        // Retain this ID even when the write outcome is ambiguous, so a late
        // successful insert and the browser still deduplicate at Meta.
        const inserted = await Promise.race([
            write.then(([, count]) => count),
            new Promise(resolve => { timer = setTimeout(() => resolve(null), 250); })
        ]);
        return inserted === 0 ? undefined : eventId;
    } catch (error) {
        const duplicate =
            error?.name === 'SequelizeUniqueConstraintError' ||
            error?.original?.code === 'ER_DUP_ENTRY' ||
            error?.parent?.code === 'ER_DUP_ENTRY';

        if (duplicate) {
            try {
                const [existing] = await query(db,
                    `SELECT m.event_id FROM meta_purchase_outbox m
                    JOIN meta_advertising_grants g ON g.grant_id=m.grant_id
                    WHERE m.order_id=:orderId
                    AND m.grant_id=:grant AND m.method=:method
                    AND g.revoked=FALSE AND g.expires_at>NOW(3)
                    LIMIT 1`,
                    { orderId: String(order.id), grant, method },
                    QueryTypes.SELECT
                );
                return existing?.event_id || undefined;
            } catch {
                console.warn('[meta-purchase] duplicate lookup failed');
                return undefined;
            }
        }

        console.warn('[meta-purchase] queue write failed');
        return eventId;
    } finally {
        clearTimeout(timer);
    }
}

async function send(config, event, fetcher = fetch) {
    try {
        const response = await fetcher(`https://graph.facebook.com/${config.version}/${config.pixel}/events`, {
            method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
            headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ data: [event], ...(config.testCode && { test_event_code: config.testCode }) })
        });
        if ([408, 429].includes(response.status) || response.status >= 500) return 'retry';
        if (!response.ok) return 'discard';
        return (await response.json()).events_received === 1 ? 'sent' : 'retry';
    } catch {
        return 'retry';
    }
}

async function drain(db, config, fetcher) {
    await query(db, `UPDATE meta_purchase_outbox m LEFT JOIN meta_advertising_grants g ON g.grant_id=m.grant_id
        SET m.finished=TRUE,m.payload=NULL WHERE m.finished=FALSE
        AND (m.created_at<=NOW(3)-INTERVAL 24 HOUR OR g.grant_id IS NULL OR g.revoked=TRUE OR g.expires_at<=NOW(3) OR (m.attempts>=8 AND m.next_at<=NOW(3)))`);
    await query(db, 'DELETE FROM meta_purchase_outbox WHERE finished=TRUE AND created_at<NOW(3)-INTERVAL 7 DAY');
    await query(db, 'DELETE FROM meta_advertising_grants WHERE expires_at<NOW(3)-INTERVAL 7 DAY');
    const eligible = `o.status NOT IN ('cancelled','refunded')
        AND o.payment_status NOT IN ('refunded','partially_refunded')
        AND (m.method='cash' OR (o.payment_status='paid' AND EXISTS (
            SELECT 1 FROM gateway_payment_attempts a JOIN payments p ON p.id=a.payment_id
            WHERE a.order_id=m.order_id AND p.order_id=m.order_id AND p.payment_status='paid'
            AND a.provider='payable' AND a.environment='live' AND a.provenance='live_provider'
            AND a.status='confirmed')))`;
    const rows = await query(db, `SELECT CAST(m.order_id AS CHAR) AS order_id FROM meta_purchase_outbox m JOIN orders o ON o.id=m.order_id
        WHERE m.finished=FALSE AND m.next_at<=NOW(3) AND ${eligible} ORDER BY m.next_at LIMIT 10`, {}, QueryTypes.SELECT);
    for (const row of rows) {
        const lease = randomUUID();
        const orderId = String(row.order_id);
        await query(db, `UPDATE meta_purchase_outbox SET lease=:lease, attempts=attempts+1,
            next_at=NOW(3)+INTERVAL 60 SECOND WHERE order_id=:orderId AND finished=FALSE AND next_at<=NOW(3)`, { lease, orderId });
        const [claimed] = await query(db, `SELECT m.*, FLOOR(UNIX_TIMESTAMP(CASE WHEN m.method='cash' THEN m.created_at
            ELSE (SELECT MAX(p.payment_date) FROM payments p WHERE p.order_id=m.order_id
                AND p.payment_method='card' AND p.payment_status='paid') END)) AS event_time
            FROM meta_purchase_outbox m JOIN meta_advertising_grants g ON g.grant_id=m.grant_id
            JOIN orders o ON o.id=m.order_id WHERE m.lease=:lease AND m.order_id=:orderId AND m.finished=FALSE
            AND g.revoked=FALSE AND g.expires_at>NOW(3) AND ${eligible}`, { lease, orderId }, QueryTypes.SELECT);
        if (!claimed) continue;
        const data = typeof claimed.payload === 'string' ? JSON.parse(claimed.payload) : claimed.payload;
        const matchingAllowed = matchingDataAllowed(
            data?.user_data,
            config.matchingPolicy,
            claimed.grant_id
        );

        const result = matchingAllowed &&
            Number(claimed.event_time) > 0 ? await send(config, {
            event_name: 'Purchase', event_id: claimed.event_id, event_time: Number(claimed.event_time),
            action_source: 'website', event_source_url: storefront + '/',
            user_data: data.user_data, custom_data: data.custom_data
        }, fetcher) : 'discard';
        if (result === 'retry') {
            await query(db, `UPDATE meta_purchase_outbox SET lease=NULL, next_at=TIMESTAMPADD(SECOND,:delay,NOW(3))
                WHERE order_id=:orderId AND lease=:lease`, { orderId, lease, delay: 30 * 2 ** Number(claimed.attempts) });
        } else {
            await query(db, `UPDATE meta_purchase_outbox SET lease=NULL, finished=TRUE, payload=NULL
                WHERE order_id=:orderId AND lease=:lease`, { orderId, lease });
            if (result === 'discard') console.warn('[meta-purchase] event rejected');
        }
    }
}

module.exports = { configuration, consentRoutes, enqueuePurchase, purchasePayload, clientAddress, grantExpiry, changeGrant, send, drain, externalId, policyAcceptsGrant, matchingDataAllowed };
