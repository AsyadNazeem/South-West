'use strict';

const { TextDecoder } = require('node:util');

const MAX_BYTES = 100 * 1024;

function parsePayableWebhook(buffer, encoding = 'utf-8') {
    function invalid() {
        throw new Error('Invalid webhook representation');
    }

    if (!Buffer.isBuffer(buffer) ||
        buffer.length === 0 ||
        buffer.length > MAX_BYTES ||
        !/^utf-?8$/i.test(encoding)) {
        invalid();
    }

    let source;

    try {
        source = new TextDecoder('utf-8', {
            fatal: true,
            ignoreBOM: true
        }).decode(buffer);

        // Validate the complete JSON grammar first.
        JSON.parse(source);
    } catch {
        invalid();
    }

    let offset = 0;

    function whitespace() {
        while (offset < source.length &&
            /[ \t\r\n]/.test(source[offset])) {
            offset++;
        }
    }

    function take(character) {
        whitespace();

        if (source[offset] !== character) invalid();

        offset++;
    }

    function string() {
        whitespace();

        if (source[offset] !== '"') invalid();

        const start = offset++;

        while (offset < source.length) {
            const character = source[offset++];

            if (character === '\\') {
                offset++;
            } else if (character === '"') {
                return JSON.parse(
                    source.slice(start, offset)
                );
            }
        }

        invalid();
    }

    const result = Object.create(null);
    const keys = new Set();

    take('{');
    whitespace();

    if (source[offset] !== '}') {
        while (true) {
            const key = string();

            if (keys.has(key) ||
                ['__proto__', 'constructor', 'prototype']
                    .includes(key)) {
                invalid();
            }

            keys.add(key);

            take(':');
            whitespace();

            if (source[offset] === '"') {
                result[key] = string();
            } else {
                // Preserve numeric lexemes without Number conversion.
                const match = source.slice(offset).match(
                    /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/
                );

                if (match) {
                    const value = match[0];

                    if (key === 'payableAmount') {
                        if (!/^\d+(?:\.\d{1,2})?$/.test(value)) {
                            invalid();
                        }
                    } else if (key === 'statusCode') {
                        if (!/^-?\d+$/.test(value)) invalid();
                    } else if (
                        ['paymentType', 'paymentMethod'].includes(key)
                    ) {
                        if (!/^\d{1,3}$/.test(value)) invalid();
                    } else {
                        invalid();
                    }

                    result[key] = value;
                    offset += value.length;
                } else if (
                    !['merchantKey', 'payableOrderId',
                        'payableTransactionId', 'payableAmount',
                        'payableCurrency', 'invoiceNo',
                        'statusCode', 'checkValue'].includes(key)
                ) {
                    // Permit unsigned scalar metadata only.
                    const literal = source.slice(offset)
                        .match(/^(?:true|false|null)/);

                    if (!literal) invalid();

                    offset += literal[0].length;
                } else {
                    invalid();
                }
            }

            whitespace();

            if (source[offset] === '}') break;

            take(',');
        }
    }

    take('}');
    whitespace();

    if (offset !== source.length) invalid();

    return result;
}

module.exports = { parsePayableWebhook };
