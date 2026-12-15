'use strict';

function payableTransport(env = process.env) {
    const explicit = env.PAYABLE_TRANSPORT;
    const sdk = env.PAYABLE_SDK_ENABLED;
    if (sdk !== undefined && !['true', 'false'].includes(sdk)) return null;
    if (explicit === undefined) return sdk === 'true' ? 'jsdk' : 'direct_api';
    if (!['direct_api', 'jsdk'].includes(explicit)) return null;
    if (sdk !== undefined && sdk !== (explicit === 'jsdk' ? 'true' : 'false')) return null;
    return explicit;
}

module.exports = { payableTransport };
