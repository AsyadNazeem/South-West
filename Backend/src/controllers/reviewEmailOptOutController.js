'use strict';

const {
    verifyOptOutToken,
    unsubscribeReviewEmail
} = require('../services/reviewEmailOptOutService');

function page(title, message, content = '') {
    return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport"
        content="width=device-width, initial-scale=1">
    <meta name="robots" content="noindex,nofollow">
    <title>${title} | South West</title>
    <style>
        * { box-sizing: border-box; }

        body {
            margin: 0;
            background: #f4f7f5;
            color: #26332b;
            font-family: Arial, sans-serif;
            line-height: 1.65;
        }

        main {
            max-width: 540px;
            margin: 64px auto;
            background: white;
            border: 1px solid #dce5df;
            border-radius: 14px;
            overflow: hidden;
        }

        header {
            background: #193c32;
            color: white;
            padding: 24px;
            text-align: center;
            font-size: 24px;
            font-weight: bold;
        }

        section { padding: 32px; }

        h1 {
            font-size: 24px;
            line-height: 1.3;
            margin: 0 0 16px;
        }

        p { color: #526159; }

        button {
            background: #193c32;
            color: white;
            padding: 14px 22px;
            border: 0;
            border-radius: 7px;
            font-size: 15px;
            cursor: pointer;
            width: 100%;
        }

        a { color: #193c32; }

        footer {
            padding: 18px;
            text-align: center;
            font-size: 12px;
            color: #68716c;
            border-top: 1px solid #e5e7eb;
        }

        @media (max-width: 600px) {
            main { margin: 24px 16px; }
            section { padding: 24px; }
        }
    </style>
</head>
<body>
    <main>
        <header>South West</header>
        <section>
            <h1>${title}</h1>
            <p>${message}</p>
            ${content}
            <p><a href="https://southwest.lk">
                Return to South West
            </a></p>
        </section>
        <footer>
            South West | Customer email preferences
        </footer>
    </main>
</body>
</html>`;
}

function setHeaders(res) {
    res.set({
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'X-Robots-Tag': 'noindex, nofollow',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy':
            "default-src 'none'; style-src 'unsafe-inline'; " +
            "form-action 'self'; base-uri 'none'; " +
            "frame-ancestors 'none'"
    });
}

exports.showConfirmation = async (req, res) => {
    setHeaders(res);

    try {
        const token = req.query.token;

        if (!verifyOptOutToken(token)) {
            return res.status(400).send(page(
                'Invalid unsubscribe link',
                'This unsubscribe link is not valid.'
            ));
        }

        return res.send(page(
            'Unsubscribe from review emails',
            'You can stop receiving product review invitations ' +
            'and reminders from South West.',
            `<form method="POST"
                action="/api/review-email/unsubscribe">
                <input type="hidden" name="token"
                    value="${token}">
                <p>Your order confirmations, invoices, delivery
                    updates and warranty emails will not be affected.</p>
                <button type="submit">
                    Confirm unsubscribe
                </button>
            </form>`
        ));
    } catch {
        return res.status(500).send(page(
            'Something went wrong',
            'Unable to load your email preferences. Please try again.'
        ));
    }
};

exports.confirmUnsubscribe = async (req, res) => {
    setHeaders(res);

    try {
        await unsubscribeReviewEmail(req.body?.token);

        return res.send(page(
            'You have unsubscribed',
            'You will no longer receive product review invitations ' +
            'or reminders at this email address.',
            '<p>Your transactional emails will continue as normal.</p>'
        ));
    } catch (error) {
        if (error.status === 400) {
            return res.status(400).send(page(
                'Invalid unsubscribe link',
                'This unsubscribe link is not valid.'
            ));
        }

        return res.status(500).send(page(
            'Something went wrong',
            'Unable to save your email preferences. Please try again.'
        ));
    }
};
