'use strict';

const {Op,QueryTypes}=require('sequelize');
const db=require('../models');
const {availableStockSql,withStockAvailabilitySql}=require('./stockAvailability');
const {evaluate}=require('./merchantOffers');
const {assignedImage}=require('./variantImageAssignments');
const {
    inferGroup,
    inferPhoneCaseGroup,
    inferTechnicalGroup
}=require('./merchantVariantDimensions');
const {policyApprovals}=require('./merchantPolicies');
const {shippingSnapshot,shippingCoverage}=require('./merchantShipping');
const {reviewDetails}=require('./merchantContent');
const {resolveCatalogOffers}=require('./customerPricingService');
const campaigns=require('./discountCampaignService');
const {getStockConfirmationSettings}=require('./stockConfirmationService');
const {isValidUploadedImagePath}=require('../utils/fileStorage');

async function merchantCatalog({
    transaction: existingTransaction = null,
    validateCrawl = true
} = {}) {
    const automation = process.env.MERCHANT_AUTOMATION_ENABLED === 'true';

    const readCatalogue = async transaction => {
        const options={transaction,raw:true};
        const [items,variants,brands,images,reviews,stock,confirmation]=await Promise.all([
            db.Item.findAll({...options,order:[['id','ASC']]}),db.ItemVariant.findAll({...options,order:[['id','ASC']]}),
            db.Brand.findAll({...options,where:{is_active:true}}),
            db.ItemImage.findAll({...options,where:{is_active:true},order:[['is_primary','DESC'],['sort_order','ASC'],['id','ASC']]}),
            db.sequelize.query('SELECT variant_id,gtin,mpn,evidence,dimensions_json FROM merchant_variant_reviews',{...options,type:QueryTypes.SELECT}),
            withStockAvailabilitySql(includeAllocations => db.sequelize.query(`SELECT s.item_id,s.variant_id,SUM(GREATEST(0,${availableStockSql('s', includeAllocations)})) available
                FROM inventory_stock s JOIN inventory_locations l ON l.id=s.location_id AND l.is_active=1 AND l.location_type='online'
                WHERE s.is_active=1 GROUP BY s.item_id,s.variant_id`,{...options,type:QueryTypes.SELECT}), db.sequelize, transaction),
            getStockConfirmationSettings({transaction})]);
        const assignments =
            process.env.MERCHANT_VARIANT_IMAGES_ENABLED === 'true'
                ? await db.sequelize.query(
                    'SELECT variant_id,image_id FROM item_variant_image_assignments',
                    {...options,type:QueryTypes.SELECT}
                )
                : [];

        const assignmentsByVariant = new Map(
            assignments.map(row => [String(row.variant_id),row])
        );

        const validImages = [];
        const imageUrls = new Map();

        const byItem=new Map(items.map(i=>[String(i.id),i]));
        const byBrand=new Map(brands.map(b=>[String(b.id),b.name]));
        const reviewed=new Map(reviews.map(r=>[String(r.variant_id),{...r,dimensions:JSON.parse(r.dimensions_json || '{}')}]));
        const available=new Map(stock.map(r=>[r.item_id+':'+r.variant_id,Number(r.available)]));
        const media=new Map(), groups=new Map();
        for (const image of images) {
            if (!await isValidUploadedImagePath(image.file_path)) continue;
            const key=String(image.item_id), paths=media.get(key) || [];
            const rel=image.file_path.replace(/^\/?(?:uploads\/)?/,'');
            paths.push('https://api.southwest.lk/uploads/'+rel.split('/').map(encodeURIComponent).join('/'));
            media.set(key,paths);
            validImages.push(image);
            imageUrls.set(String(image.id),paths[paths.length-1]);
        }
        for (const v of variants.filter(v=>Number(v.is_active))) {
            const key=String(v.item_id), group=groups.get(key) || [];
            group.push(v);groups.set(key,group);
        }
        const prices=await resolveCatalogOffers({...db,Op,...campaigns},{items,variants,transaction});
        const deliveryRates=await db.sequelize.query(
            `SELECT d.id AS district_id,d.district_name,
                    a.id AS area_id,a.area_name,
                    a.first_kg_charge,a.additional_kg_charge
             FROM delivery_districts d
             LEFT JOIN delivery_areas a
               ON a.district_id=d.id AND a.status=1
             WHERE d.status=1
             ORDER BY d.id,a.id`,
            {...options,type:QueryTypes.SELECT}
        );
        const shipping=shippingSnapshot(deliveryRates);
        const approvals=policyApprovals();
        const policy={confirmation,shipping:false,
            crawl:automation || process.env.MERCHANT_VARIANT_CRAWL_APPROVED==='true',returns:approvals.returns.approved};
        const inferredGroups = new Map();
        const phoneCaseGroups = new Map();
        const technicalGroups = new Map();

        if (process.env.MERCHANT_AUTO_VARIANT_DIMENSIONS === 'true') {
            for (const [key, group] of groups) {
                if (group.length < 2) continue;

                // Never override or mix manually reviewed dimensions.
                const hasManualDimensions = group.some(v =>
                    Object.keys(
                        reviewed.get(String(v.id))?.dimensions || {}
                    ).length > 0
                );

                if (hasManualDimensions) continue;

                const phoneCases = inferPhoneCaseGroup(
                    byItem.get(key), group
                );

                if (phoneCases) {
                    phoneCaseGroups.set(key, phoneCases);
                    continue;
                }

                const inferred = inferGroup(byItem.get(key), group);

                if (inferred) {
                    inferredGroups.set(key, inferred);
                    continue;
                }

                // Technical groups require a separate feature flag.
                if (process.env.MERCHANT_TECHNICAL_VARIANT_OPTIONS === 'true') {
                    const technical = inferTechnicalGroup(
                        byItem.get(key), group
                    );

                    if (technical) {
                        technicalGroups.set(key, technical);
                    }
                }
            }
        }

        return variants.map(variant=>{
            const key=String(variant.item_id), id=String(variant.id), item=byItem.get(key), group=groups.get(key) || [];
            if (!item) throw new Error('Incomplete catalog ownership');
            const dimensions=group.map(v=>Object.entries(reviewed.get(String(v.id))?.dimensions || {}).sort());
            const verifiedGroup=dimensions.every(d=>d.length && JSON.stringify(d.map(x=>x[0]))===JSON.stringify(dimensions[0].map(x=>x[0]))) &&
                new Set(dimensions.map(d=>JSON.stringify(d))).size===group.length;
            const verifiedImage = assignedImage(
                variant,
                assignmentsByVariant.get(id),
                validImages
            );

            const verifiedImageUrl = verifiedImage
                ? imageUrls.get(String(verifiedImage.id))
                : null;

            const row={
                item,
                variant,
                brand:byBrand.get(String(item.brand_id)),
                images:verifiedImageUrl
                    ? [verifiedImageUrl]
                    : media.get(key)||[],
                review:reviewed.get(id),
                stock:available.get(key+':'+id)||0,
                price:prices.get(id),
                groupSize:group.length,
                verifiedGroup,
                inferredDimensions:
                    phoneCaseGroups.get(key)?.get(id)?.dimensions ||
                    inferredGroups.get(key)?.get(id) || null,
                inferredGroupSuffix:
                    phoneCaseGroups.get(key)?.get(id)?.groupSuffix || null,
                inferredVariantOptions:
                    technicalGroups.get(key)?.get(id)?.variantOptions || null
            };
            const coverage=shippingCoverage(item,shipping);
            return {
                ...evaluate(row,{
                    ...policy,
                    shipping:coverage.approved && approvals.shipping.approved
                }),
                review:{
                    ...reviewDetails(row),
                    verified_image_id:verifiedImage
                        ? String(verifiedImage.id)
                        : null,
                    shipping_coverage:{
                        ...coverage,
                        approved:coverage.approved &&
                            approvals.shipping.approved,
                        reasons:[
                            ...new Set([
                                ...coverage.reasons,
                                ...approvals.shipping.reasons
                            ])
                        ]
                    },
                    return_policy:approvals.returns
                }
            };
        });
    };

    const rows = existingTransaction
        ? await readCatalogue(existingTransaction)
        : await db.sequelize.transaction(
            {
                readOnly: true,
                isolationLevel: 'REPEATABLE READ'
            },
            readCatalogue
        );

    // Automatically inferred colour variants require
    // verified variant-specific images before submission.
    if (process.env.MERCHANT_AUTO_VARIANT_DIMENSIONS === 'true') {
        for (const row of rows) {
            if (!row.payload) continue;

            const attributes = row.payload.productAttributes;

            const requiresVariantImage = Boolean(
                attributes.itemGroupId &&
                (
                    attributes.color ||
                    (attributes.variantOptions || []).some(option =>
                        ['Pack quantity', 'Compatible phone model']
                            .includes(option.name)
                    )
                )
            );

            if (
                requiresVariantImage &&
                !row.review?.verified_image_id
            ) {
                delete row.payload;
                delete row.hash;

                row.reasons.push({
                    code: 'VARIANT_IMAGE_VERIFICATION_REQUIRED',
                    classification: 'review'
                });
            }
        }
    }

    if (!automation || !validateCrawl) return rows;

    const {validateCatalogueCrawl} =
        require('./merchantCrawlValidation');

    return validateCatalogueCrawl(rows);
}
function summarize(rows) {
    const reasons={};
    for(const row of rows) for(const {code} of row.reasons) reasons[code]=(reasons[code]||0)+1;
    return {variants:rows.length,eligible:rows.filter(r=>!r.reasons.length).length,excluded:rows.filter(r=>r.reasons.length).length,
        manualReview:rows.filter(r=>r.reasons.some(x=>x.classification==='review')).length,reasons};
}
module.exports={merchantCatalog,summarize};
