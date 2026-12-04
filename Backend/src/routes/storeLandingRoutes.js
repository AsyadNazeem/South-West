'use strict';
const router = require('express').Router();
const { sequelize } = require('../models');
const { inventory } = require('../services/storeLandings');
const { getStoreProducts } = require('../controllers/storeProductController');
const { namespaces, slugPattern } = require('../utils/landingIdentity');

router.get('/', async (req,res) => {
    try {
        const data = await inventory(sequelize);
        res.json({success:true, count:data.length, data});
    } catch (error) {
        console.error('Landing inventory unavailable', error.message);
        res.status(503).json({success:false});
    }
});
router.get('/:kind/:slug/:page', async (req,res) => {
    const { kind, slug, page } = req.params;
    if (!Object.hasOwn(namespaces,kind) || slug.length > 120 || !slugPattern.test(slug) ||
        !/^[1-9]\d{0,3}$/.test(page) || Number(page)>5000) return res.status(404).json({success:false});
    try {
        const all = await inventory(sequelize);
        const entity = all.find(row => row.kind === kind && row.slug === slug);
        if (!entity) return res.status(404).json({success:false});
        const related = all.filter(row => row.kind === 'category' && kind === 'category' &&
            (row.id === entity.ancestors.at(-1) || row.ancestors.at(-1) === entity.id));
        const ids = [entity.id,...all.filter(row => kind === 'category' && row.ancestors.includes(entity.id)).map(row => row.id)];
        return getStoreProducts({query:{paginate:'1',limit:'20',catalogPage:page}}, res, {landing:{entity,related,ids,categories:all.filter(e=>e.kind==="category"), preview:req.query.preview === "1"}});
    } catch (error) {
        console.error('Landing lookup unavailable', error.message);
        res.status(503).json({success:false});
    }
});
module.exports = router;
