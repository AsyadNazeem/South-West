'use strict';

const RULES = Object.freeze({
    hp: [
        /\b\d{2}-[A-Z]{2}\d{3,5}[A-Z]{1,4}\b/gi
    ],
    yesido: [
        /\b[A-Z]{1,5}\d{1,5}[A-Z]?\b/gi
    ],
    plokama: [
        /\b(?:PK|VM|WM|DT|K|V|P)[- ]?\d{1,5}(?:\s+Pro)?\b/gi
    ],
    r8: [
        /\bR8[- ](\d{3,5}[A-Z]?)\b/gi
    ],
    ldnio: [
        /\b[A-Z]{1,5}\d{1,5}[A-Z]?(?:-\d{1,3}W)?\b/gi
    ],
    onten: [
        /\bOTN[- ]?[A-Z0-9]{2,15}\b/gi
    ],
    celebrat: [
        /\b[A-Z]{1,4}[-]?\d{1,5}[A-Z]?\b/gi
    ],
    ugreen: [
        /\b\d{5}\b/g,
        /\b[A-Z]{1,4}\d{2,5}\b/gi
    ],
    anker: [
        /\bA\d{4,10}[A-Z0-9]*\b/gi
    ],
    asus: [
        /\b[A-Z]\d{3,5}[A-Z]{1,4}-[A-Z0-9]{3,12}\b/gi
    ]
});

const RESTRICTED_BRANDS = new Set([
    'apple',
    'kingston'
]);

function normalizeBrand(value) {
    return String(value || '').trim().toLowerCase();
}

function normalizeCandidate(value) {
    return String(value || '')
        .trim()
        .replace(/\s+/g, ' ')
        .toUpperCase();
}

function isNoise(value) {
    return /^(?:USB\d*|TYPE[- ]?C|USB[- ]?C|HDMI\d*|DDR[345]|CAT[5678]|IP\d{2}|BT\d*|QC\d*|PD\d*|[A-Z]*\d+(?:GB|TB|MAH|MHZ|GHZ|HZ|MM|CM|W|V|M))$/i
        .test(value);
}

module.exports = {
    RULES,
    RESTRICTED_BRANDS,
    normalizeBrand,
    normalizeCandidate,
    isNoise
};
