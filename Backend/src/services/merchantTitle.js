'use strict';

const WORDS = new Set(`
    wireless wired gaming mechanical keyboard mouse
    optical rechargeable portable bluetooth speaker
    headphones headset earphones earbuds microphone
    charger charging adapter cable connector
    braided fast power bank battery batteries
    monitor display screen stand mount adjustable
    laptop desktop computer cooling cooler fan
    case cover silicone crystal clear magnetic
    protective protector transparent hybrid
    black white blue green red yellow pink
    purple grey gray silver gold
    memory storage external internal
    hub reader card network switch router
    smart watch smartwatch digital
    professional universal original
    ultra max pro mini plus
    with for and the from
    inch inches pack piece pieces
`.trim().split(/\s+/));

function normalizeMerchantTitle(value, protectedValues = []) {
    if (typeof value !== 'string') return value;

    const protectedWords = new Set(
        protectedValues
            .filter(v => typeof v === 'string')
            .flatMap(v => v.toUpperCase().match(/[A-Z0-9]+/g) || [])
    );

    return value.replace(
        /\b[A-Z][A-Z0-9]*\b/g,
        word => {
            if (protectedWords.has(word)) return word;
            if (!WORDS.has(word.toLowerCase())) return word;

            return word[0] + word.slice(1).toLowerCase();
        }
    );
}

module.exports = {normalizeMerchantTitle};
