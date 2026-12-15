'use strict';

if (require.main === module) {
    require('dotenv').config({ quiet: true });
    if (require('../src/config/stagingEnvironment').requiresStagingProtection()) {
        throw new Error('STAGING_STANDALONE_WORKER_BLOCKED');
    }
}

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const HOST = '127.0.0.1';
const PORT = 5002;
const BACKEND_PORT = 5001;
const MAX_BYTES = 100 * 1024;
const PATH = '/api/gateway/webhooks/payment';
const LOGO_PATH = '/SWLogo.png';
const LOGO_BYTES = fs.readFileSync(path.resolve(
    __dirname,
    '../../Frontend/Customer/public/SWLogo.png'
));

function createServer() {
    const server = http.createServer(async (req, res) => {
    function respond(status, message) {
        res.writeHead(status, {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store'
        });

        res.end(JSON.stringify({ message }));
    }

    const localOrigin = `http://${HOST}:${PORT}`;
    const returnUrl = req.method === 'GET' && req.url?.startsWith('/') &&
        URL.canParse(req.url, localOrigin) && new URL(req.url, localOrigin);

    if (returnUrl && returnUrl.origin === localOrigin &&
        returnUrl.pathname === '/payment-result') {
        res.writeHead(303, {
            'Location': 'http://localhost:5174/payment-result',
            'Cache-Control': 'no-store',
            'Referrer-Policy': 'no-referrer'
        });

        return res.end();
    }

    if (req.url === LOGO_PATH && req.method === 'GET') {
        res.writeHead(200, {
            'Content-Type': 'image/png',
            'Content-Length': LOGO_BYTES.length,
            'Cache-Control': 'public, max-age=3600',
            'X-Content-Type-Options': 'nosniff'
        });

        return res.end(LOGO_BYTES);
    }

    if (req.url !== PATH) {
        return respond(404, 'Not found');
    }

    if (req.method !== 'POST') {
        return respond(405, 'Method not allowed');
    }

    const contentType = req.headers['content-type'] || '';

    if (!/^application\/json(?:\s*;|$)/i.test(contentType)) {
        return respond(415, 'JSON required');
    }

    if (req.headers['content-encoding'] &&
        req.headers['content-encoding'] !== 'identity') {
        return respond(415, 'Unsupported encoding');
    }

    const chunks = [];
    let size = 0;

    try {
        for await (const chunk of req) {
            size += chunk.length;

            if (size > MAX_BYTES) {
                return respond(413, 'Payload too large');
            }

            chunks.push(chunk);
        }

        if (size === 0) {
            return respond(400, 'Empty request');
        }

        const response = await fetch(
            `http://${HOST}:${BACKEND_PORT}${PATH}`,
            {
                method: 'POST',
                redirect: 'error',
                headers: {
                    'Content-Type': contentType
                },
                body: Buffer.concat(chunks),
                signal: AbortSignal.timeout(15000)
            }
        );

        if (!response.ok) {
            return respond(
                response.status >= 500 ? 503 : 400,
                'Webhook not accepted'
            );
        }

        const result = await response.json();

        if (result.Status !== 200) {
            return respond(503, 'Invalid acknowledgement');
        }

        res.writeHead(200, {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store'
        });

        res.end(JSON.stringify({ Status: 200 }));

        console.log('Webhook accepted by backend');

    } catch {
        if (!res.headersSent && !res.destroyed) {
            respond(503, 'Webhook temporarily unavailable');
        }
    }
    });

    server.requestTimeout = 20000;
    server.headersTimeout = 10000;
    server.maxHeadersCount = 50;
    server.maxConnections = 20;

    return server;
}

if (require.main === module) {
    const server = createServer();
    server.listen(PORT, HOST, () => {
        console.log('PAYable sandbox webhook forwarder ready');
        console.log(`Listening: http://${HOST}:${PORT}`);
        console.log(`Allowed endpoint: POST ${PATH}`);
    });
}

module.exports = { createServer };
