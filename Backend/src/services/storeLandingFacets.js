'use strict';

const { Op, QueryTypes } = require('sequelize');
const db = require('../models');
const { getLandingFacetRows } = require('../utils/storeProductListingQuery');
const { getProductsWithValidImages } = require('../utils/productStockHistory');
const { getActiveCampaigns } = require('./discountCampaignService');

async function collectionFacets(entity, all) {
    const ids = [entity.id, ...all.filter(row => entity.kind === 'category' &&
        row.kind === 'category' && row.ancestors.includes(entity.id)).map(row => row.id)];
    const scopeColumn = entity.kind === 'brand' ? 'brand_id' : 'category_id';
    const scoped = await db.Item.findAll({where:{is_active:true,[scopeColumn]:{[Op.in]:ids}}, attributes:['id'], raw:true});
    const now = new Date();
    const [imageIds,campaigns] = await Promise.all([
        getProductsWithValidImages(scoped.map(row=>row.id)),getActiveCampaigns(now, undefined, { pricingOnly: true })
    ]);
    const rows = await getLandingFacetRows({sequelize:db.sequelize,now,campaigns,
        imageItemIds:[...imageIds],kind:entity.kind,ids});
    if (!rows.length) return {minPrice:null,maxPrice:null,brands:[],categories:[],warranties:[],colors:[],totalProducts:0};
    const itemIds = rows.map(row=>row.id);
    const brandIds = new Set(rows.map(row=>String(row.brand_id)));
    const categoryIds = new Set(rows.map(row=>String(row.category_id)));
    const warrantyIds = [...new Set(rows.filter(row=>row.warranty_id!=null).map(row=>row.warranty_id))];
    const [warranties, colorRows] = await Promise.all([
        warrantyIds.length ? db.Warranty.findAll({where:{is_active:true,id:{[Op.in]:warrantyIds}},attributes:['id','name'],raw:true}) : [],
        // Match both colour sources supported by the existing listing filter.
        db.sequelize.query(`
            SELECT color_name AS name, hex_code AS hex FROM item_colors WHERE item_id IN (:itemIds)
            UNION
            SELECT c.color_name AS name,c.hex_code AS hex FROM item_variants v
            INNER JOIN item_variant_colors vc ON vc.variant_id=v.id
            INNER JOIN item_colors c ON c.id=vc.color_id
            WHERE v.item_id IN (:itemIds)
        `,{replacements:{itemIds},type:QueryTypes.SELECT})
    ]);
    const byName = (a,b)=>a.name.localeCompare(b.name);
    const colors = new Map();
    for (const row of colorRows) {
        const name = String(row.name||'').trim();
        // The existing filter uses a comma-separated value list.
        if (!name || name.includes(',') || /[\x00-\x1f\x7f]/.test(name)) continue;
        const key=name.toLowerCase();
        if (!colors.has(key)) colors.set(key,{name,hex:/^#[0-9a-f]{6}$/i.test(row.hex||'')?row.hex:null});
    }
    const categories = all.filter(row=>row.kind==='category');
    const relatedIds = new Set(categoryIds);
    for (const row of categories) if (categoryIds.has(row.id)) for (const id of row.ancestors) relatedIds.add(id);
    let minPrice=Infinity,maxPrice=0;
    for (const row of rows) {
        const price=Number(row.price);
        if (!Number.isFinite(price) || price<=0) throw new Error('Invalid facet price');
        minPrice=Math.min(minPrice,price);
        maxPrice=Math.max(maxPrice,price);
    }
    return {
        totalProducts:rows.length,
        minPrice:Math.floor(minPrice),maxPrice:Math.ceil(maxPrice),
        brands:entity.kind==='category'?all.filter(row=>row.kind==='brand'&&brandIds.has(row.id)).map(({id,name})=>({id,name})).sort(byName):[],
        categories:entity.kind==='brand'?categories.filter(row=>relatedIds.has(row.id)).map(({id,name,ancestors})=>({id,name,ancestors})).sort(byName):[],
        warranties:warranties.map(({id,name})=>({id:String(id),name})).sort(byName),
        colors:[...colors.values()].sort(byName)
    };
}
module.exports={collectionFacets};
