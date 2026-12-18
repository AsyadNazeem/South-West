import { parsePhoneNumber } from 'libphonenumber-js/max';

const phoneError = 'Please enter a valid Sri Lankan phone number.';

function validSriLankanPhone(value) {
    if (typeof value !== 'string' || !/^\+?[0-9(][0-9(). \t\u00a0-]*$/.test(value.trim())) {
        return false;
    }
    const number = parsePhoneNumber(value.trim(), { defaultCountry: 'LK', extract: false });
    return number?.country === 'LK' && number.isValid() && !number.ext;
}

export { phoneError, validSriLankanPhone };

export const postalFormatError = 'Please enter a valid five-digit postal code.'
export const validPostalFormat = value => typeof value === 'string' && /^[0-9]{5}$/.test(value)
