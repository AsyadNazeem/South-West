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
const filterKeys = new Set(['sort','minPrice','maxPrice','minRating','brandIds','categoryIds','warrantyIds','colors','inStock']);
const idList = /^[1-9]\d{0,19}(?:,[1-9]\d{0,19}){0,99}$/;
function landingFilters(query, kind) {
    const result = {};
    for (const [key,value] of Object.entries(query)) {
        if (typeof value !== 'string' || value.length > 2048) return null;
        if (key === 'preview') { if (value !== '1') return null; continue; }
        if (!filterKeys.has(key)) return null;
        if (key === 'sort' && !['relevance','price_asc','price_desc','name_asc'].includes(value)) return null;
        if (['minPrice','maxPrice','minRating'].includes(key)) {
            if (!/^\d{1,10}(?:\.\d{1,2})?$/.test(value) || Number(value) > (key === 'minRating' ? 5 : 1e9)) return null;
        }
        if (['brandIds','warrantyIds','categoryIds'].includes(key) && !idList.test(value)) return null;
        if (key === 'categoryIds' && (kind !== 'brand' || value.includes(','))) return null;
        if (key === 'brandIds' && kind !== 'category') return null;
        if (key === 'colors' && (!value.trim() || /[\x00-\x1f\x7f]/.test(value))) return null;
        if (key === 'inStock' && value !== '1') return null;
        result[key]=value;
    }
    if (query.preview === '1' && Object.keys(result).length) return null;
    if (result.minPrice !== undefined && result.maxPrice !== undefined && Number(result.minPrice)>Number(result.maxPrice)) return null;
    return result;
}

router.get('/:kind/:slug/filters', async (req,res) => {
    const { kind, slug } = req.params;
    res.set('Cache-Control','no-store');
    if (!Object.hasOwn(namespaces,kind) || slug.length>120 || !slugPattern.test(slug)) return res.status(404).json({success:false});
    if (Object.keys(req.query).length) return res.status(400).json({success:false,message:'Invalid facet query'});
    try {
        const all=await inventory(sequelize);
        const entity=all.find(row=>row.kind===kind && row.slug===slug);
        if (!entity) return res.status(404).json({success:false});
        const { collectionFacets }=require('../services/storeLandingFacets');
        res.json({success:true,data:await collectionFacets(entity,all)});
    } catch(error) {
        console.error('Landing filter options unavailable',error.message);
        res.status(503).json({success:false,message:'Unable to load collection filters'});
    }
});

router.get('/:kind/:slug/:page', async (req,res) => {
    const { kind, slug, page } = req.params;
    if (!Object.hasOwn(namespaces,kind) || slug.length > 120 || !slugPattern.test(slug) ||
        !/^[1-9]\d{0,3}$/.test(page) || Number(page)>5000) return res.status(404).json({success:false});
    const filters = landingFilters(req.query, kind);
    if (!filters) return res.status(400).json({success:false,message:'Invalid landing filters'});
    try {
        const all = await inventory(sequelize);
        const entity = all.find(row => row.kind === kind && row.slug === slug);
        if (!entity) return res.status(404).json({success:false});
        const related = all.filter(row => row.kind === 'category' && kind === 'category' &&
            (row.id === entity.ancestors.at(-1) || row.ancestors.at(-1) === entity.id));
        const ids = [entity.id,...all.filter(row => kind === 'category' && row.ancestors.includes(entity.id)).map(row => row.id)];
        // A category selected within a brand includes only its visible descendants.
        if (filters.categoryIds) {
            const selected = all.find(e => e.kind === 'category' && e.id === filters.categoryIds);
            if (!selected) return res.status(400).json({success:false,message:'Invalid category filter'});
            filters.categoryIds = [selected.id,...all.filter(e=>e.kind==='category' && e.ancestors.includes(selected.id)).map(e=>e.id)].join(',');
        }
        return getStoreProducts({query:{...filters,paginate:'1',limit:'20',catalogPage:page}}, res, {landing:{entity,related,ids,categories:all.filter(e=>e.kind==="category"), preview:req.query.preview === "1"}});
    } catch (error) {
        console.error('Landing lookup unavailable', error.message);
        res.status(503).json({success:false});
    }
});
module.exports = router;
