const express = require('express');
const { rateLimit } = require('express-rate-limit');
const { records } = require('../data/sri-lanka-postcodes');
const { postalError } = require('../utils/sriLankanAddress');

const router = express.Router();
router.use(rateLimit({ windowMs: 60_000, limit: 90, standardHeaders: 'draft-8', legacyHeaders: false }));

router.get('/', (req, res) => {
    const { code, q } = req.query;
    if (code !== undefined) {
        const message = postalError(code);
        if (message) {
            return res.status(typeof code === 'string' && /^[0-9]{5}$/.test(code) ? 404 : 400).json({ message });
        }
        return res.json({ results: records.filter(record => record.code === code) });
    }

    if (typeof q !== 'string' || q.trim().length < 2 || q.length > 80 || !/[a-z0-9]/i.test(q)) {
        return res.status(400).json({ message: 'Enter 2 to 80 characters to search for a postal code or locality.' });
    }

    const query = q.trim().toLowerCase();
    const results = records.filter(record =>
        record.code.startsWith(query) || record.locality.toLowerCase().includes(query)
    ).slice(0, 20);
    return res.json({ results });
});

module.exports = router;
