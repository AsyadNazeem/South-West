'use strict';

const { createHash } = require('node:crypto');
const nodemailer = require('nodemailer');
const { sandboxEmailsDisabled } = require('../config/sandboxEmailGate');

const transporters = new Map();

const SENDERS = {
    noreply: 'noreply@southwest.lk',
    info: 'info@southwest.lk',
    support: 'support@southwest.lk',
    sales: 'sales@southwest.lk',
    orders: 'orders@southwest.lk',
    admin: 'admin@southwest.lk'
};

function getTransporter(senderKey = 'noreply') {
    if (transporters.has(senderKey)) {
        return transporters.get(senderKey);
    }

    const provider = (process.env.EMAIL_PROVIDER || 'smtp')
        .trim()
        .toLowerCase();

    let config;

    if (provider === 'mailpit') {
        config = {
            host: process.env.MAILPIT_HOST || '127.0.0.1',
            port: Number(process.env.MAILPIT_PORT || 1025),
            secure: false
        };
    } else if (provider === 'brevo') {
        const user = process.env.BREVO_SMTP_LOGIN;
        const pass = process.env.BREVO_SMTP_KEY;

        if (!user || !pass) {
            throw new Error('Brevo SMTP credentials are not configured');
        }

        config = {
            host: 'smtp-relay.brevo.com',
            port: 587,
            secure: false,
            auth: { user, pass }
        };
    } else if (provider === 'smtp') {
        const suffix = senderKey.toUpperCase();

        const user =
            process.env[`SMTP_USER_${suffix}`] ||
            process.env.SMTP_USER;

        const pass =
            process.env[`SMTP_PASS_${suffix}`] ||
            process.env.SMTP_PASS;

        if (!process.env.SMTP_HOST) {
            throw new Error('Email delivery is not configured');
        }

        config = {
            host: process.env.SMTP_HOST,
            port: Number(process.env.SMTP_PORT || 587),
            secure: process.env.SMTP_SECURE === 'true'
        };

        if (user && pass) {
            config.auth = { user, pass };
        }
    } else {
        throw new Error(`Unsupported email provider: ${provider}`);
    }

    if (senderKey === 'orders' &&
        require('../config/payableLiveGate').payableLiveOutboxEnabled() && !config.secure) {
        config.requireTLS = true;
    }
    config.connectionTimeout = 30000;
    config.greetingTimeout = 30000;
    config.socketTimeout = 120000;

    const transporter = nodemailer.createTransport(config);
    transporters.set(senderKey, transporter);

    return transporter;
}

function getSender(senderKey = 'noreply') {
    const address =
        process.env[`EMAIL_FROM_${senderKey.toUpperCase()}`] ||
        SENDERS[senderKey] ||
        SENDERS.noreply;

    const name = process.env.SMTP_FROM_NAME || 'South West';

    return `${name} <${address}>`;
}

async function sendEmail(senderKey, message) {
    if (sandboxEmailsDisabled()) {
        throw Object.assign(new Error('Sandbox email delivery is suppressed.'), {
            code: 'SANDBOX_EMAIL_SUPPRESSED'
        });
    }
    message = await embedEmailProductImages(message);

    return getTransporter(senderKey).sendMail({
        ...message,
        from: getSender(senderKey)
    });
}

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, character => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[character]);
}

function emailButton(label, url) {
    return `
        <table role="presentation" cellspacing="0" cellpadding="0"
            style="margin:24px 0">
            <tr>
                <td bgcolor="#193c32" style="border-radius:8px">
                    <a href="${escapeHtml(url)}"
                        style="display:inline-block;padding:14px 26px;
                        color:#ffffff;font-size:14px;font-weight:bold;
                        text-decoration:none;border-radius:8px">
                        ${escapeHtml(label)}
                    </a>
                </td>
            </tr>
        </table>`;
}

function brandedEmail({ heading, preheader, body }) {
    const logo = process.env.SOUTH_WEST_LOGO_URL ||
        'https://southwest.lk/SWLogo.png';

    return `<!doctype html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="color-scheme" content="light">
    <title>${escapeHtml(heading)}</title>
    <style>
        body, table, td, a {
            font-family: Arial, Helvetica, sans-serif;
        }
        table {
            border-spacing: 0;
        }
        img {
            border: 0;
            max-width: 100%;
        }
        a {
            color: #193c32;
        }
        @media only screen and (max-width: 600px) {
            .sw-outer {
                padding: 12px 8px !important;
            }
            .sw-content {
                padding: 22px 18px !important;
            }
            .sw-heading {
                font-size: 23px !important;
            }
        }
    </style>
</head>
<body style="margin:0;padding:0;background:#f5f6f4;
    color:#252a27;font-family:Arial,Helvetica,sans-serif">

    <div style="display:none;max-height:0;overflow:hidden;
        opacity:0;mso-hide:all">
        ${escapeHtml(preheader || heading)}
    </div>

    <table role="presentation" width="100%" cellpadding="0"
        cellspacing="0" bgcolor="#f5f6f4">
        <tr>
            <td align="center" class="sw-outer"
                style="padding:32px 12px">

                <table role="presentation" width="640"
                    cellpadding="0" cellspacing="0"
                    style="width:100%;max-width:640px;
                    background:#ffffff;border:1px solid #e4e8e5;
                    border-radius:12px;overflow:hidden">

                    <tr>
                        <td bgcolor="#193c32" height="5"
                            style="font-size:0;line-height:0">
                            &nbsp;
                        </td>
                    </tr>

                    <tr>
                        <td align="center" bgcolor="#193c32"
                            style="background:#193c32;padding:26px 24px;
                            border-bottom:1px solid #e4e8e5">

                            <a href="https://southwest.lk"
                                style="text-decoration:none">
                                <img src="${escapeHtml(logo)}"
                                    alt="South West" width="165"
                                    style="display:block;width:165px;
                                    max-width:100%;height:auto;
                                    color:#ffffff;font-size:22px;
                                    font-weight:bold">
                            </a>

                        </td>
                    </tr>

                    <tr>
                        <td class="sw-content"
                            style="padding:30px 32px;
                            font-size:15px;line-height:1.7;
                            overflow-wrap:break-word">

                            <h1 class="sw-heading"
                                style="font-size:26px;
                                line-height:1.3;font-weight:700;
                                color:#193c32;margin:0 0 22px">
                                ${escapeHtml(heading)}
                            </h1>

                            ${body}

                        </td>
                    </tr>

                    <tr>
                        <td bgcolor="#f1f5f2" align="center"
                            style="padding:24px 20px;
                            border-top:1px solid #e4e8e5">

                            <p style="margin:0 0 8px;
                                font-size:14px;font-weight:bold;
                                color:#193c32">
                                Need assistance?
                            </p>

                            <p style="margin:0 0 12px;
                                font-size:13px;line-height:1.7;
                                color:#68716c">
                                Our customer support team is here to help.
                                <br>
                                <a href="mailto:support@southwest.lk"
                                    style="color:#193c32">
                                    support@southwest.lk
                                </a>
                            </p>

                            <a href="https://southwest.lk"
                                style="color:#193c32;font-size:13px;
                                font-weight:bold;text-decoration:none">
                                Visit South West
                            </a>

                        </td>
                    </tr>

                </table>

                <p style="margin:18px 0 0;font-size:12px;
                    color:#68716c;text-align:center">
                    &copy; ${new Date().getFullYear()} South West.
                    All rights reserved.
                </p>

            </td>
        </tr>
    </table>
</body>
</html>`;
}

async function sendVerificationCode(email, code, purpose) {
    const isActivation = purpose === 'activation';
    const isPasswordChange = purpose === 'password_change';

    const subject = isPasswordChange
        ? 'Your South West password-change code'
        : isActivation
            ? 'Activate your South West customer account'
            : 'Verify your South West email address';

    const message = isPasswordChange
        ? `Your South West password-change code is: ${code}`
        : `Your South West verification code is: ${code}`;

    await sendEmail('noreply', {
        to: email,
        subject,
        html: brandedEmail({
            heading: isActivation ? 'Verify your email address' : isPasswordChange ? 'Confirm your password change' : 'Your verification code',
            preheader: 'Your South West verification code',
            body: `<p style="font-size:15px;line-height:1.6">Use this code to continue:</p><p style="background:#f1f5f2;border-radius:6px;padding:18px;text-align:center;font-size:30px;font-weight:bold;letter-spacing:8px;color:#193c32">${escapeHtml(code)}</p><p style="font-size:14px;line-height:1.6">This code expires in 10 minutes and can only be used once. Do not share it with anyone. If you did not request it, you can ignore this email.</p>`
        }),
        text: [
            message,
            '',
            'This code expires in 10 minutes and can only be used once.',
            'If you did not request this code, you can ignore this email.'
        ].join('\n')
    });
}

async function sendCustomerPasswordSetupInvitation(
    email,
    customerCode,
    token
) {
    const frontendUrl = process.env.CUSTOMER_APP_URL;

    if (!frontendUrl) {
        throw new Error('CUSTOMER_APP_URL is not configured');
    }

    const setupUrl = new URL('/set-password', frontendUrl);
    setupUrl.searchParams.set('token', token);

    await sendEmail('noreply', {
        to: email,
        subject: 'Set up your South West customer account',
        html: brandedEmail({
            heading: 'Welcome to South West',
            preheader: 'Set up your South West customer account.',
            body: `
                <p>Welcome! Set up your password to access your customer account.</p>

                <div style="background:#f1f5f2;border:1px solid #e4e8e5;
                    border-radius:8px;padding:18px;margin:20px 0">
                    <p style="margin:0;color:#68716c;font-size:13px">
                        Customer code
                    </p>
                    <p style="margin:6px 0 0;color:#193c32;
                        font-size:20px;font-weight:bold">
                        ${escapeHtml(customerCode)}
                    </p>
                </div>

                ${emailButton('Set up your password', setupUrl.toString())}

                <p style="font-size:14px">
                    This link expires in 10 minutes and can only be used once.
                </p>

                <p style="font-size:13px;color:#68716c">
                    If you were not expecting this invitation,
                    you can ignore this email.
                </p>`
        }),
        text: [
            'Welcome to South West!',
            '',
            `Your customer code is: ${customerCode}`,
            '',
            'Use the link below to set your account password:',
            setupUrl.toString(),
            '',
            'This link expires in 10 minutes and can only be used once.',
            'If you were not expecting this invitation, you can ignore this email.'
        ].join('\n')
    });
}

async function sendCustomerPasswordReset(email, token) {
    const frontendUrl = process.env.CUSTOMER_APP_URL;
    if (!frontendUrl) throw new Error('CUSTOMER_APP_URL is not configured');

    const resetUrl = new URL('/reset-password', frontendUrl);
    // URL fragments are not sent in HTTP requests or Referer headers.
    resetUrl.hash = `token=${encodeURIComponent(token)}`;

    await sendEmail('noreply', {
        to: email,
        subject: 'Reset your South West password',
        html: brandedEmail({
            heading: 'Reset your password',
            preheader: 'A password reset was requested for your South West account.',
            body: `<p style="font-size:15px;line-height:1.6">Use the button below to choose a new password. This link expires in 20 minutes and can only be used once.</p>${emailButton('Reset password', resetUrl.toString())}<p style="font-size:14px;line-height:1.6">If you did not request a password reset, you can ignore this email.</p>`
        }),
        text: [
            'A password reset was requested for your South West account.',
            '',
            'Use this secure link to create a new password:',
            resetUrl.toString(),
            '',
            'This link expires in 20 minutes and can only be used once.',
            'If you did not request a password reset, you can ignore this email.',
            '',
            'South West',
        ].join('\n'),
    });
}

function formatOrderDetails({
    orderNumber,
    customerName,
    customerEmail,
    phone,
    address,
    items,
    subtotal,
    discountAmount,
    shippingAmount,
    normalDeliveryAmount,
    additionalShippingAmount,
    totalAmount,
    paymentMethod,
    paymentStatus
}) {
    const itemLines = (items || []).map((item, index) =>
        `${index + 1}. ${item.name}${item.variantName ? ` - ${item.variantName}` : ''} | Qty: ${item.quantity} | ` +
        `Unit price: LKR ${Number(item.unitPrice || 0).toFixed(2)} | ` +
        `Line total: LKR ${Number(item.lineTotal || 0).toFixed(2)}` +
        (item.included || []).map(part => `
   Included: ${part.name} · ${part.variant} × ${part.quantity}`).join('')
    );

    const addressLines = address
        ? [
            address.recipient_name,
            address.phone,
            address.address_line_1,
            address.address_line_2,
            address.city,
            address.state,
            address.postal_code,
            address.country
        ].filter(Boolean)
        : [];

    return [
        `Order: ${orderNumber}`,
        `Customer: ${customerName || 'Customer'}`,
        `Email: ${customerEmail || 'Not provided'}`,
        `Phone: ${phone || address?.phone || 'Not provided'}`,
        '',
        'DELIVERY ADDRESS',
        ...addressLines,
        '',
        'ORDER ITEMS',
        ...(itemLines.length ? itemLines : ['No item details available']),
        '',
        'PAYMENT SUMMARY',
        `Subtotal: LKR ${Number(subtotal || 0).toFixed(2)}`,
        `Discount: LKR ${Number(discountAmount || 0).toFixed(2)}`,
        `Delivery: LKR ${Number(normalDeliveryAmount ?? shippingAmount ?? 0).toFixed(2)}`,
        ...(Number(additionalShippingAmount || 0) > 0 ? [`Additional shipping: LKR ${Number(additionalShippingAmount).toFixed(2)}`] : []),
        `Total: LKR ${Number(totalAmount || 0).toFixed(2)}`,
        `Payment method: ${paymentMethod || 'Not provided'}`,
        `Payment status: ${paymentStatus || 'Unpaid'}`
    ].join('\n');
}


function emailMoney(value) {
    const amount = Number(value ?? 0);

    return Number.isFinite(amount)
        ? 'LKR ' + amount.toLocaleString('en-LK', {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2
        })
        : 'Not available';
}

function emailPaymentMethod(value) {
    const key = String(value || '').trim().toLowerCase();

    if (['cash', 'cod', 'cash_on_delivery'].includes(key)) {
        return 'Cash on Delivery';
    }

    return emailStatusLabel(value);
}

function emailStatusLabel(value) {
    return String(value || 'Not provided')
        .replace(/_/g, ' ')
        .replace(/\b\w/g, char => char.toUpperCase());
}

function emailSectionHeading(label) {
    return `<h2 style="font-size:17px;line-height:1.4;
        color:#193c32;margin:26px 0 12px;font-weight:bold">
        ${escapeHtml(label)}</h2>`;
}

function emailDetailRow(label, value, highlight = false) {
    return `<tr>
        <td style="padding:7px 0;font-size:13px;color:#68716c;
            vertical-align:top">${escapeHtml(label)}</td>
        <td align="right" style="padding:7px 0 7px 12px;
            font-size:13px;vertical-align:top;
            color:${highlight ? '#193c32' : '#252a27'};
            font-weight:${highlight ? 'bold' : 'normal'};
            overflow-wrap:anywhere">${escapeHtml(value)}</td>
    </tr>`;
}

function emailInformationCard(rows) {
    return `<table role="presentation" width="100%"
        cellpadding="0" cellspacing="0"
        style="background:#f1f5f2;border:1px solid #e4e8e5;
        border-radius:8px;margin:12px 0">
        <tr><td style="padding:12px 16px">
            <table role="presentation" width="100%"
                cellpadding="0" cellspacing="0">${rows}</table>
        </td></tr>
    </table>`;
}


function emailQuantity(value) {
    const number = Number(value);
    return value != null && Number.isFinite(number)
        ? String(number)
        : String(value ?? '');
}

function emailFormattedMoney(value) {
    if (value == null || value === '') return 'Not available';

    const normalized = String(value)
        .replace(/^LKR\s*/i, '')
        .replace(/,/g, '')
        .trim();

    return normalized !== '' && Number.isFinite(Number(normalized))
        ? emailMoney(Number(normalized))
        : String(value);
}

async function embedEmailProductImages(message) {
    if (typeof message.html !== 'string') return message;

    const fs = require('fs/promises');
    const path = require('path');
    const { randomUUID } = require('crypto');
    const { UPLOAD_ROOT } = require('../utils/fileStorage');

    let html = message.html;
    const attachments = [...(message.attachments || [])];

    const matches = [...html.matchAll(
        /<img\b[^>]*data-sw-product-image="true"[^>]*>/gi
    )];

    if (!matches.length) return message;

    const cache = new Map();
    let embeddedCount = 0;

    for (const match of matches) {
        const tag = match[0];
        const src = tag.match(/\bsrc="([^"]+)"/i);
        let replacement = '';

        try {
            if (!src) throw new Error('Missing image source');

            const url = new URL(src[1].replace(/&amp;/g, '&'));

            if (url.protocol !== 'https:' ||
                !url.pathname.startsWith('/uploads/items/images/')) {
                throw new Error('Invalid product image URL');
            }

            const relative = decodeURIComponent(
                url.pathname.slice('/uploads/'.length)
            );

            if (!cache.has(relative)) {
                if (embeddedCount >= 20) {
                    throw new Error('Email image limit reached');
                }

                const root = await fs.realpath(UPLOAD_ROOT);
                const candidate = path.resolve(root, relative);
                const actual = await fs.realpath(candidate);

                if (!actual.startsWith(root + path.sep)) {
                    throw new Error('Invalid upload path');
                }

                const stat = await fs.stat(actual);

                if (!stat.isFile() || stat.size > 20 * 1024 * 1024) {
                    throw new Error('Invalid image file size');
                }

                const sharp = require('sharp');

                const buffer = await sharp(actual, {
                    limitInputPixels: 40000000
                })
                    .rotate()
                    .resize(160, 160, {
                        fit: 'contain',
                        background: '#ffffff'
                    })
                    .flatten({ background: '#ffffff' })
                    .jpeg({ quality: 80 })
                    .toBuffer();

                const cid = randomUUID() + '@southwest.lk';

                attachments.push({
                    filename: 'product-' + randomUUID() + '.jpg',
                    content: buffer,
                    contentType: 'image/jpeg',
                    contentDisposition: 'inline',
                    cid
                });

                cache.set(relative, cid);
                embeddedCount++;
            }

            replacement = tag.replace(
                src[0],
                'src="cid:' + cache.get(relative) + '"'
            );

        } catch {
            replacement = '<span style="display:block;width:64px;' +
                'height:64px;background:#f1f5f2;border-radius:6px">' +
                '</span>';
        }

        html = html.replace(tag, replacement);
    }

    return {
        ...message,
        html,
        attachments
    };
}

function emailProductImage(value) {
    if (!value) return '';

    try {
        const url = new URL(String(value));

        if (url.protocol !== 'https:') return '';
        if (url.username || url.password) return '';

        return url.href;
    } catch {
        return '';
    }
}

function comboEmailImage(item) {
    const match = item.combo && /^data:image\/webp;base64,([A-Za-z0-9+/]+={0,2})$/.exec(item.coverImage || '');
    if (!match || match[1].length > 180000) return null;
    const content = Buffer.from(match[1], 'base64');
    if (content.subarray(0, 4).toString('ascii') !== 'RIFF' || content.subarray(8, 12).toString('ascii') !== 'WEBP') return null;
    const cid = 'order-combo-' + createHash('sha256').update(content).digest('hex').slice(0, 24) + '@southwest.lk';
    return { cid, content, contentType: 'image/webp', filename: 'combo-cover.webp', contentDisposition: 'inline' };
}

function orderEmailAttachments(details) {
    const images = new Map((details?.items || []).map(comboEmailImage).filter(Boolean).map(image => [image.cid, image]));
    const attachments = [...images.values()];
    if (details?.invoiceAttachment) attachments.push(details.invoiceAttachment);
    return attachments.length ? attachments : undefined;
}

function renderEmailItems(items, formatted = false) {
    if (!Array.isArray(items) || !items.length) {
        return '<p>No item details available.</p>';
    }

    const rows = items.map(item => {
        const frozen = comboEmailImage(item);
        const image = frozen ? `cid:${frozen.cid}` : emailProductImage(item.imageUrl);

        const imageCell = image
            ? `<td width="64" valign="top"
                style="padding:14px 12px 14px 0;
                border-bottom:1px solid #e4e8e5">
                <img ${frozen ? '' : 'data-sw-product-image="true"'} src="${escapeHtml(image)}"
                    alt="Product"
                    width="64" style="display:block;width:64px;
                    height:auto;border-radius:6px">
               </td>`
            : '';

        return `<tr>
            ${imageCell}
            <td valign="top"
                ${image ? '' : 'colspan="2"'}
                style="padding:14px 8px 14px 0;
                border-bottom:1px solid #e4e8e5">
                <div style="font-size:14px;font-weight:bold;
                    line-height:1.5;color:#252a27">
                    ${escapeHtml(item.name || 'Product')}
                </div>
                ${item.variantName ? `<div style="font-size:12px;
                    color:#68716c;margin-top:3px">
                    ${escapeHtml(item.variantName)}</div>` : ''}
                ${item.included?.length ? `<ul style="padding-left:16px;font-size:12px;color:#68716c">${item.included.map(component =>
                    `<li>Included: ${escapeHtml(component.name)} · ${escapeHtml(component.variant)} × ${escapeHtml(emailQuantity(component.quantity))}</li>`
                ).join('')}</ul>` : ''}
                <div style="font-size:12px;color:#68716c;margin-top:5px">
                    Qty: ${escapeHtml(emailQuantity(item.quantity))}
                    ${item.unitPrice != null
                        ? ` &times; ${escapeHtml(emailMoney(item.unitPrice))}`
                        : ''}
                </div>
            </td>
            <td align="right" valign="top"
                style="padding:14px 0 14px 8px;
                border-bottom:1px solid #e4e8e5;
                font-size:13px;font-weight:bold;color:#193c32">
                ${escapeHtml(formatted
                    ? emailFormattedMoney(item.lineTotal)
                    : emailMoney(item.lineTotal))}
            </td>
        </tr>`;
    }).join('');

    return `<table role="presentation" width="100%"
        cellpadding="0" cellspacing="0">
        <tr bgcolor="#f1f5f2">
            <td colspan="2" style="padding:10px;
                font-size:12px;color:#193c32;font-weight:bold">
                PRODUCT
            </td>
            <td align="right" style="padding:10px;
                font-size:12px;color:#193c32;font-weight:bold">
                AMOUNT
            </td>
        </tr>
        ${rows}
    </table>`;
}

function renderOrderEmailDetails(details) {
    const address = details.address || {};

    const addressLines = [
        address.recipient_name,
        address.phone,
        address.address_line_1,
        address.address_line_2,
        address.city,
        address.state,
        address.postal_code,
        address.country
    ].filter(Boolean);

    const date = details.orderDate
        ? new Date(details.orderDate)
        : null;

    const dateText = date && Number.isFinite(date.getTime())
        ? date.toLocaleString('en-GB', {
            timeZone: 'Asia/Colombo',
            day: '2-digit',
            month: 'short',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
            hour12: true
        })
        : '';

    return `
        ${emailInformationCard(
            emailDetailRow('Order number', details.orderNumber, true) +
            (dateText ? emailDetailRow('Order date', dateText) : '') +
            emailDetailRow('Order status', 'Received')
        )}

        ${emailSectionHeading('Order items')}
        ${renderEmailItems(details.items)}

        ${emailSectionHeading('Payment summary')}

        <table role="presentation" width="100%"
            cellpadding="0" cellspacing="0">
            ${emailDetailRow('Subtotal', emailMoney(details.subtotal))}
            ${emailDetailRow('Discount',
                Number(details.discountAmount || 0) > 0
                    ? '- ' + emailMoney(details.discountAmount)
                    : emailMoney(0))}
            ${emailDetailRow('Delivery',
                emailMoney(details.normalDeliveryAmount
                    ?? details.shippingAmount))}
            ${Number(details.additionalShippingAmount || 0) > 0
                ? emailDetailRow('Additional shipping',
                    emailMoney(details.additionalShippingAmount))
                : ''}
        </table>

        <table role="presentation" width="100%"
            cellpadding="0" cellspacing="0"
            bgcolor="#193c32" style="border-radius:8px;margin:14px 0">
            <tr>
                <td style="padding:16px;color:#ffffff;
                    font-size:14px;font-weight:bold">Order total</td>
                <td align="right" style="padding:16px;color:#ffffff;
                    font-size:20px;font-weight:bold">
                    ${escapeHtml(emailMoney(details.totalAmount))}
                </td>
            </tr>
        </table>

        ${emailInformationCard(
            emailDetailRow('Payment method',
                emailPaymentMethod(details.paymentMethod), true) +
            emailDetailRow('Payment status',
                emailStatusLabel(details.paymentStatus))
        )}

        ${emailSectionHeading('Customer details')}

        ${emailInformationCard(
            emailDetailRow('Name', details.customerName || 'Customer') +
            emailDetailRow('Email', details.customerEmail || 'Not provided') +
            emailDetailRow('Phone',
                details.phone || address.phone || 'Not provided')
        )}

        ${emailSectionHeading('Delivery address')}

        <table role="presentation" width="100%"
            cellpadding="0" cellspacing="0"
            style="border:1px solid #e4e8e5;border-radius:8px">
            <tr><td style="padding:16px;font-size:14px;
                line-height:1.7;color:#252a27">
                ${addressLines.length
                    ? addressLines.map(escapeHtml).join('<br>')
                    : 'Delivery address not available'}
            </td></tr>
        </table>`;
}

function buildOrderConfirmationEmail(details) {
    if (!details.customerEmail) {
        throw new Error('Customer email is missing');
    }

    return {
        to: details.customerEmail,
        subject: `South West order confirmation: ${details.orderNumber}`,
        html: brandedEmail({
            heading: 'Thank you for your order!',
            preheader: `Order ${details.orderNumber} confirmation`,
            body: `
                <p style="font-size:15px;line-height:1.7">
                    Hi ${escapeHtml(details.customerName || 'Customer')},
                    thank you for shopping with South West!
                    We have received your order successfully.
                </p>

                ${renderOrderEmailDetails(details)}

                ${details.invoiceAttachment
                    ? '<p style="font-size:13px;color:#68716c">Your invoice is attached to this email.</p>'
                    : ''}

                <p style="font-size:14px;margin-top:24px">
                    We will keep you updated on the progress of your order.
                </p>

                ${emailButton('Visit South West', 'https://southwest.lk')}
    `
        }),
        attachments: orderEmailAttachments(details),
        text: [
            `Hi ${details.customerName || 'Customer'},`,
            '',
            `Thank you for shopping with South West. Your order ${details.orderNumber} has been received.`,
            '',
            formatOrderDetails(details),
            '',
            'We will keep you updated on your order.',
            '',
            'Thank you,',
            'South West'
        ].join('\n')
    };
}

async function sendOrderConfirmationEmail(details) {
    if (details.items?.some(item => item.combo)) return { suppressed: true };
    return sendEmail('orders', buildOrderConfirmationEmail(details));
}

function buildAdminNewOrderEmail(details, recipients) {
    return {
        to: recipients,
        subject: `New South West order: ${details.orderNumber}`,
        html: brandedEmail({
            heading: 'New order received',
            preheader: `New South West order ${details.orderNumber}`,
            body: `
                <p style="font-size:15px;line-height:1.7">
                    A new online order has been received
                    and is ready for review.
                </p>

                ${renderOrderEmailDetails(details)}

                <p style="font-size:13px;color:#68716c;margin-top:24px">
                    Automated South West order notification.
                </p>
    `
        }),
        attachments: orderEmailAttachments(details),
        text: [
            'A new order has been placed.',
            '',
            formatOrderDetails(details)
        ].join('\n')
    };
}


async function sendAdminNewOrderEmail(details) {
    if (details.items?.some(item => item.combo)) return { suppressed: true };
    const recipients = (process.env.ORDER_NOTIFICATION_EMAIL || '').split(',').map(email => email.trim()).filter(Boolean);
    if (!recipients.length) throw new Error('ORDER_NOTIFICATION_EMAIL is not configured');
    return sendEmail('admin', buildAdminNewOrderEmail(details, recipients));
}


async function enrichStatusEmailDetails(details) {
    if (!details || !Array.isArray(details.items) || details.items.some(item => item.combo)) return details;
    const { getOrderEmailImages } = require('./orderEmailImageService');
    const images = await getOrderEmailImages(details.items.map(item => item.itemId));
    return { ...details, items: details.items.map(item => ({
        ...item, imageUrl: item.imageUrl || images.get(String(item.itemId)) || null
    })) };
}

function renderEmailStatusDetails(details) {
    if (!details) return '';

    return `
        ${emailSectionHeading('Order items')}
        ${renderEmailItems(details.items, true)}

        ${emailSectionHeading('Payment summary')}
        ${emailInformationCard(
            emailDetailRow(
                'Payment method',
                emailPaymentMethod(details.paymentMethod)
            ) +
            emailDetailRow(
                'Payment status',
                emailStatusLabel(details.paymentStatus)
            ) +
            (details.subtotal != null ? emailDetailRow('Subtotal', emailMoney(details.subtotal)) : '') +
            (details.shippingAmount != null ? emailDetailRow('Delivery charges', emailMoney(details.shippingAmount)) : '') +
            emailDetailRow(
                'Order total',
                emailFormattedMoney(details.totalAmount),
                true
            )
        )}
    `;
}

function renderEmailTrackingDetails(
    courierName,
    trackingNumber,
    expectedDeliveryText
) {
    return `
        ${emailSectionHeading('Delivery information')}
        ${emailInformationCard(
            emailDetailRow(
                'Courier',
                courierName || 'Not available'
            ) +
            emailDetailRow(
                'Tracking number',
                trackingNumber || 'Not available',
                true
            ) +
            emailDetailRow(
                'Expected delivery',
                expectedDeliveryText || 'Not available'
            )
        )}
    `;
}

function emailStatusBanner(status) {
    const label = String(status || 'Order update');
    const negative = /cancel|return|reject|fail/i.test(label);
    const completed = /complete|delivered/i.test(label);

    const background = negative
        ? '#fdf2f2'
        : completed ? '#e8f4ec' : '#f1f5f2';

    const color = negative ? '#9b3434' : '#193c32';

    return `
        <table role="presentation" width="100%"
            cellpadding="0" cellspacing="0"
            style="background:${background};
                border-radius:8px;margin:18px 0">
            <tr>
                <td align="center"
                    style="padding:18px;color:${color};
                    font-size:17px;font-weight:bold">
                    ${escapeHtml(label)}
                </td>
            </tr>
        </table>
    `;
}

async function buildDeliveryTrackingEmail({
    email,
    customerName,
    orderNumber,
    trackingNumber,
    courierName,
    expectedDeliveryDate,
    trackingUrl,
    orderDetails
}) {
    if (!email) {
        throw new Error('Customer email is missing');
    }

    if (!trackingNumber || !courierName) {
        throw new Error('Tracking number and courier are required');
    }

    const expectedDeliveryText = expectedDeliveryDate
        ? new Date(expectedDeliveryDate).toLocaleDateString('en-GB', {
            day: '2-digit',
            month: 'short',
            year: 'numeric',
            timeZone: 'Asia/Colombo'
        })
        : 'Not yet available';
    const itemSummaryText = (orderDetails?.items || []).map(item =>
        `- ${item.name}${item.variantName ? ` (${item.variantName})` : ''} | Qty: ${item.quantity} | ${item.lineTotal}` +
        (item.included || []).map(part => `
  Included: ${part.name} · ${part.variant} × ${part.quantity}`).join('')
    );


    return {
        to: email,
        subject: `Your South West order ${orderNumber} has been dispatched`,
        html: brandedEmail({
            heading: 'Your order has been dispatched',
            preheader: `Tracking details for order ${orderNumber}`,
            body: `
                <p>
                    Hi ${escapeHtml(customerName || 'Customer')},
                    your order is on its way!
                    It has been handed over to the courier.
                </p>

                ${emailStatusBanner('Order dispatched')}

                ${emailInformationCard(
                    emailDetailRow('Order number', orderNumber, true)
                )}

                ${renderEmailTrackingDetails(
                    courierName,
                    trackingNumber,
                    expectedDeliveryText
                )}

                ${trackingUrl
                    ? emailButton('Track your order', trackingUrl)
                    : ''}

                ${renderEmailStatusDetails(await enrichStatusEmailDetails(orderDetails))}

                <p style="font-size:14px;color:#68716c">
                    Please keep your contact number available
                    for the delivery courier.
                </p>

                <p>Thank you for shopping with South West.</p>
    `
        }),
        attachments: orderEmailAttachments(orderDetails),
        text: [
            `Hi ${customerName || 'Customer'},`,
            '',
            `Your South West order ${orderNumber} has been handed over to the courier.`,
            '',
            `Courier: ${courierName}`,
            `Tracking number: ${trackingNumber}`,
            `Expected delivery: ${expectedDeliveryText}`,
            ...(trackingUrl ? ['', `Track Your Order: ${trackingUrl}`] : []),
            ...itemSummaryText,
            '',
            'You can view your order and tracking details in your South West customer account.',
            '',
            'Thank you for shopping with South West.'
        ].join('\n')
    };
}

async function sendDeliveryTrackingEmail(details) {
    if (details.orderDetails?.items?.some(item => item.combo)) return { suppressed: true };
    return sendEmail('orders', await buildDeliveryTrackingEmail(details));
}

async function sendOrderStatusEmail({
    email,
    customerName,
    orderNumber,
    statusLabel,
    reason,
    orderDetails,
    trackingNumber,
    courierName,
    expectedDeliveryDate
}) {
    if (!email) {
        throw new Error('Customer email is missing');
    }

    const lines = [
        `Hi ${customerName || 'Customer'},`,
        '',
        `Your South West order ${orderNumber} has been updated.`,
        '',
        `New status: ${statusLabel}`
    ];

    if (reason) {
        lines.push('', `Reason: ${reason}`);
    }

    if (trackingNumber || courierName) {
        lines.push('', `Courier: ${courierName || 'Not available'}`);
        lines.push(`Tracking number: ${trackingNumber || 'Not available'}`);
        lines.push(`Expected delivery: ${expectedDeliveryDate ? formatDate(expectedDeliveryDate) : 'Not available'}`);
    }

    lines.push(
        '',
        'You can view your order in your South West customer account.',
        '',
        'Thank you for shopping with South West.'
    );

    if (orderDetails) {
        lines.push('', `Payment method: ${orderDetails.paymentMethod || 'Not provided'}`);
        lines.push(`Payment status: ${orderDetails.paymentStatus || 'Unpaid'}`);
        lines.push(`Order total: ${orderDetails.totalAmount || 'Not available'}`);
        for (const item of orderDetails.items || []) {
            lines.push(`- ${item.name}${item.variantName ? ` (${item.variantName})` : ''}, Qty ${item.quantity}, ${item.lineTotal}`);
        }
    }

    await sendEmail('orders', {
        to: email,
        subject: `Update on your South West order ${orderNumber}`,
        html: brandedEmail({
            heading: statusLabel,
            preheader: `Update on order ${orderNumber}`,
            body: `
                <p>
                    Hi ${escapeHtml(customerName || 'Customer')},
                    ${escapeHtml(getStatusMessage(statusLabel))}
                </p>

                ${emailStatusBanner(statusLabel)}

                ${emailInformationCard(
                    emailDetailRow('Order number', orderNumber, true)
                )}

                ${reason ? `
                    <table role="presentation" width="100%"
                        cellpadding="0" cellspacing="0"
                        style="background:#fff6e8;border-radius:8px;
                            margin:16px 0">
                        <tr>
                            <td style="padding:16px;color:#805b25">
                                <strong>Additional information</strong>
                                <p style="margin:8px 0 0">
                                    ${escapeHtml(reason)}
                                </p>
                            </td>
                        </tr>
                    </table>
                ` : ''}

                ${trackingNumber || courierName
                    ? renderEmailTrackingDetails(
                        courierName,
                        trackingNumber,
                        expectedDeliveryDate
                            ? formatDate(expectedDeliveryDate)
                            : 'Not available'
                    )
                    : ''}

                ${renderEmailStatusDetails(await enrichStatusEmailDetails(orderDetails))}

                ${statusLabel === 'Order Completed'
                    ? `<p style="font-size:14px">
                        Thank you for choosing South West.
                        We hope you enjoy your purchase.
                       </p>`
                    : `<p style="font-size:14px">
                        Thank you for shopping with South West.
                       </p>`}

                ${emailButton('Visit South West', 'https://southwest.lk')}
    `
        }),
        attachments: orderDetails?.invoiceAttachment ? [orderDetails.invoiceAttachment] : undefined,
        text: lines.join('\n')
    });
}

function formatDate(value) {
    return new Date(value).toLocaleDateString('en-GB', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        timeZone: 'Asia/Colombo'
    });
}

function getStatusMessage(statusLabel) {
    const messages = {
        'Order Confirmed': 'We have confirmed your order.',
        'Order Ready to Deliver': 'Your order is being prepared for delivery.',
        'Order Handed Over to Courier': 'Your order has been handed to the courier.',
        'Order Completed': 'Your order has been completed and delivered.',
        'Order Returned': 'Your order has been marked as returned.',
        'Order Cancelled': 'Your order has been cancelled.'
    };
    return messages[statusLabel] || 'There is an update to your order.';
}

async function sendWarrantyUpdate(to, claim, history) {
    const url = new URL('/account/warranty-claims/' + claim.id, process.env.CUSTOMER_APP_URL || 'https://southwest.lk');
    const subject = 'South West warranty claim ' + claim.reference + ' · ' + history.new_status;
    const lines = [claim.product, history.previous_status && 'Previous status: ' + history.previous_status,
        'Current status: ' + history.new_status, warrantyTime(history.created_at), history.message].filter(Boolean);
    return sendEmail('support', { to, subject, messageId: '<warranty-' + history.id + '@southwest.lk>',
        text: [subject, ...lines, url.href].join('\n'),
        html: brandedEmail({ heading: 'Warranty claim update', body:
            emailInformationCard(emailDetailRow('Claim reference', claim.reference, true) +
                emailDetailRow('Product', claim.product) +
                (history.previous_status ? emailDetailRow('Previous status', history.previous_status) : '') +
                emailDetailRow('Current status', history.new_status, true) +
                emailDetailRow('Updated', warrantyTime(history.created_at))) +
            (history.message ? '<p>' + escapeHtml(history.message) + '</p>' : '') +
            emailButton('View warranty claim', url.href) }) });
}

function warrantyTime(value) {
    return new Date(value).toLocaleString('en-GB', { timeZone: 'Asia/Colombo', timeZoneName: 'short' });
}

async function sendAdminWarrantyClaim(user, claim, history, photos, videos) {
    const url = new URL('/admin/sales/warranty-claims/' + claim.id, process.env.ADMIN_APP_URL || 'https://admin.southwest.lk');
    const subject = 'New Warranty Claim Received | ' + claim.reference;
    const lines = [claim.customer_name, 'Order: ' + claim.order_number, claim.invoice_number && 'Invoice: ' + claim.invoice_number,
        claim.product, warrantyTime(history.created_at), claim.reason, photos + ' photos · ' + videos + ' videos'].filter(Boolean);
    return sendEmail('admin', { to: user.email, subject, messageId: '<warranty-' + history.id + '-staff-' + user.id + '@southwest.lk>',
        text: [subject,...lines,url.href].join('\n'),
        html: brandedEmail({ heading: 'New warranty claim received', body:
            emailInformationCard(emailDetailRow('Claim reference', claim.reference, true) +
                emailDetailRow('Customer', claim.customer_name) +
                emailDetailRow('Order', claim.order_number) +
                (claim.invoice_number ? emailDetailRow('Invoice', claim.invoice_number) : '') +
                emailDetailRow('Product', claim.product) +
                emailDetailRow('Submitted', warrantyTime(history.created_at)) +
                emailDetailRow('Attachments', photos + ' photos / ' + videos + ' videos')) +
            '<p>' + escapeHtml(claim.reason) + '</p>' +
            emailButton('Review warranty claim', url.href) }) });
}


async function sendProductReviewInvitation({
    to,
    customerName,
    orderNumber,
    invitationId,
    products,
    unsubscribeUrl,
    isReminder = false
}) {
    if (!to || !invitationId || !products?.length) {
        throw new Error('Missing review invitation details');
    }

    function secureUrl(value) {
        const url = new URL(value);

        if (
            url.protocol !== 'https:' ||
            url.username ||
            url.password
        ) {
            throw new Error('Invalid review email URL');
        }

        return url.href;
    }

    const googleUrl = secureUrl(
        process.env.REVIEW_EMAIL_GOOGLE_URL ||
        'https://g.page/r/CaKCKbGqXYRYEBM/review'
    );

    const optOutUrl = secureUrl(unsubscribeUrl);

    const heading = isReminder
        ? 'Have you had a chance to try your purchase?'
        : 'How was your purchase?';

    const subject = isReminder
        ? 'A friendly reminder to review your purchase | South West'
        : 'Share your experience with South West';

    const greeting = customerName
        ? `Hi ${customerName},`
        : 'Hi there,';

    const introduction = isReminder
        ? 'We would still love to hear about your recent purchase. Your feedback helps other customers make informed decisions.'
        : 'We hope you are enjoying your recent purchase. Share your experience and help other customers shop with confidence.';

    const productRows = products.map(product => {
        const name = String(product.name || 'Product');
        const reviewUrl = secureUrl(product.reviewUrl);
        const image = emailProductImage(product.imageUrl);

        return `
            <tr>
                <td style="padding:18px 0;
                    border-bottom:1px solid #e5e7eb;">
                    <table role="presentation"
                        width="100%" cellspacing="0"
                        cellpadding="0">
                        <tr>
                            ${image ? `
                            <td width="88"
                                valign="top"
                                style="padding-right:16px;">
                                <img
                                    data-sw-product-image="true"
                                    src="${escapeHtml(image)}"
                                    width="72" height="72"
                                    alt="Product"
                                    style="display:block;
                                        border-radius:8px;
                                        border:1px solid #e5e7eb;"
                                />
                            </td>` : ''}
                            <td valign="middle">
                                <p style="margin:0 0 12px;
                                    font-size:15px;
                                    font-weight:600;
                                    color:#17251e;">
                                    ${escapeHtml(name)}
                                </p>
                                ${emailButton(
                                    'Write a review',
                                    reviewUrl
                                )}
                            </td>
                        </tr>
                    </table>
                </td>
            </tr>
        `;
    }).join('');

    const body = `
        <p>${escapeHtml(greeting)}</p>
        <p>${escapeHtml(introduction)}</p>

        ${emailInformationCard(
            emailDetailRow(
                'Order number',
                orderNumber || '',
                true
            )
        )}

        ${emailSectionHeading('Your purchased products')}

        <table role="presentation" width="100%"
            cellspacing="0" cellpadding="0">
            ${productRows}
        </table>

        <p style="font-size:13px;color:#64748b;
            margin:20px 0;">
            Your review link is unique to your purchase.
            Please do not share it with others.
        </p>

        <table role="presentation" width="100%"
            cellspacing="0" cellpadding="0"
            style="background:#f5f8f6;
                border:1px solid #dce6df;
                border-radius:10px;">
            <tr>
                <td style="padding:22px;">
                    <h3 style="margin:0 0 10px;
                        font-size:17px;color:#174b36;">
                        How was your shopping experience?
                    </h3>
                    <p style="margin:0 0 16px;">
                        We'd also love to hear about your
                        overall experience with South West.
                        All honest feedback is welcome.
                    </p>
                    ${emailButton(
                        'Leave a Google review',
                        googleUrl
                    )}
                </td>
            </tr>
        </table>

        <p style="margin-top:24px;">
            Thank you for shopping with South West.
        </p>

        <p style="font-size:12px;color:#64748b;
            text-align:center;margin-top:24px;">
            You received this email because you
            completed a purchase with South West.
            <br />
            <a href="${escapeHtml(optOutUrl)}"
                style="color:#64748b;text-decoration:underline;">
                Unsubscribe from review invitations
            </a>
        </p>
    `;

    const text = [
        heading,
        '',
        greeting,
        introduction,
        '',
        `Order: ${orderNumber || ''}`,
        '',
        ...products.flatMap(product => [
            String(product.name || 'Product'),
            `Write a review: ${secureUrl(product.reviewUrl)}`,
            ''
        ]),
        'Share your shopping experience on Google:',
        googleUrl,
        '',
        'Thank you for shopping with South West.',
        '',
        'Unsubscribe from review invitations:',
        optOutUrl
    ].join('\n');

    const stage = isReminder ? 'reminder' : 'initial';

    return sendEmail('orders', {
        to,
        subject,
        messageId:
            `<review-${invitationId}-${stage}@southwest.lk>`,
        text,
        html: brandedEmail({
            heading,
            preheader: introduction,
            body
        })
    });
}

async function sendGatewayPaidInvoice(message, { signal } = {}) {
    if (!require('../config/payableLiveGate').payableLiveOutboxEnabled() ||
        sandboxEmailsDisabled() || signal?.aborted) {
        throw new Error('LIVE_OUTBOX_DISABLED');
    }
    const to = message.to;
    if (typeof to !== 'string' || !/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(to) ||
        typeof message.subject !== 'string' || typeof message.text !== 'string' ||
        message.attachments?.length !== 1 ||
        message.attachments[0].contentType !== 'application/pdf' ||
        !Buffer.isBuffer(message.attachments[0].content)) {
        throw new Error('INVALID_PAID_INVOICE_MESSAGE');
    }
    const attachment = message.attachments[0];
    const result = await sendEmail('orders', {
        to,
        subject: message.subject,
        text: message.text,
        html: brandedEmail({
            heading: 'Payment confirmed',
            preheader: message.subject,
            body: message.text.split('\n').map(line =>
                '<p style="font-size:15px;line-height:1.7">' + escapeHtml(line) + '</p>').join('')
        }),
        attachments: [{ filename: attachment.filename, content: attachment.content,
            contentType: attachment.contentType }]
    });
    // SMTP acceptance is not inbox delivery. Unknown outcomes must not be retried.
    const accepted = Array.isArray(result?.accepted) && result.accepted.length === 1 &&
        typeof result.accepted[0] === 'string' &&
        result.accepted[0].trim().toLowerCase() === to.trim().toLowerCase() &&
        Array.isArray(result.rejected) && result.rejected.length === 0 &&
        (!result.pending || result.pending.length === 0);
    return { accepted };
}

module.exports = {
    buildOrderConfirmationEmail,
    buildAdminNewOrderEmail,
    buildDeliveryTrackingEmail,
    sendGatewayPaidInvoice,
    sendProductReviewInvitation,
    sendAdminWarrantyClaim,
    sendWarrantyUpdate,
    sendVerificationCode,
    sendCustomerPasswordSetupInvitation,
    sendCustomerPasswordReset,
    sendDeliveryTrackingEmail,
    sendOrderStatusEmail,
    sendOrderConfirmationEmail,
    sendAdminNewOrderEmail
};
