const { parsePhoneNumber } = require('libphonenumber-js/max');

const { records } = require('../data/sri-lanka-postcodes');
const postalCodes = new Set(records.map(record => record.code));

const phoneError = 'Please enter a valid Sri Lankan phone number.';

function validSriLankanPhone(value) {
    if (typeof value !== 'string' || !/^\+?[0-9(][0-9(). \t\u00a0-]*$/.test(value.trim())) {
        return false;
    }
    const number = parsePhoneNumber(value.trim(), { defaultCountry: 'LK', extract: false });
    return number?.country === 'LK' && number.isValid() && !number.ext;
}

function postalError(value) {
    if (typeof value !== 'string' || !/^[0-9]{5}$/.test(value)) {
        return 'Please enter a valid five-digit postal code.';
    }
    if (!postalCodes.has(value)) {
        return 'This postal code could not be found in the Sri Lanka postal code directory.';
    }
    return '';
}

function addressError(address) {
    return validSriLankanPhone(address.phone) ? postalError(address.postal_code) : phoneError;
}

module.exports = { addressError, phoneError, postalError, validSriLankanPhone };
