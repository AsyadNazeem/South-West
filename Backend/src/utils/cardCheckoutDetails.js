'use strict';

function validateCardCheckoutDetails(address, email) {
    const required = [
        'recipient_name',
        'phone',
        'address_line_1',
        'city',
        'country',
        'postal_code'
    ];

    for (const field of required) {
        if (
            typeof address?.[field] !== 'string' ||
            !address[field].trim()
        ) {
            return `${field.replace(/_/g, ' ')} is required for card payment.`;
        }
    }

    if (address.recipient_name.trim().split(/\s+/).length < 2) {
        return 'Please enter your first and last name for card payment.';
    }

    if (
        typeof email !== 'string' ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
    ) {
        return 'A valid email address is required for card payment.';
    }

    return null;
}

module.exports = { validateCardCheckoutDetails };
