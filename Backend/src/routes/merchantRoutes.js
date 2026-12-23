'use strict';
const router=require('express').Router();
const authenticate=require('../middleware/authMiddleware');
const {requirePermission}=require('../middleware/requirePermission');
const {sequelize,ItemVariant}=require('../models');
const {recordAuditLog}=require('../services/auditLogService');
const {reviewFields}=require('../services/merchantOffers');
const {configuration,client}=require('../services/merchantApi');
const {synchronize,history}=require('../services/merchantSync');
const {catalogId}=require('../utils/catalogId');
router.use(authenticate);
router.get('/preview',requirePermission('products.view'),async(req,res)=>{
    try {res.json(await synchronize());} catch {res.status(503).json({message:'Merchant catalog review unavailable.'});}
});
router.get('/status',requirePermission('products.view'),async(req,res)=>{
    try {res.json({configuration:configuration(),runs:await history()});} catch {res.status(503).json({message:'Merchant history unavailable.'});}
});
router.get('/diagnostics',requirePermission('products.view'),async(req,res)=>{
    try {
        const {readSnapshot}=require('../services/merchantDiagnosticsStore');
        res.set('Cache-Control','private, no-store');
        res.json(await readSnapshot());
    } catch {
        res.status(503).json({
            message:'Google diagnostics temporarily unavailable.'
        });
    }
});
router.get('/connection',requirePermission('products.update'),async(req,res)=>{
    try {res.json(await client().check());} catch {res.status(503).json({message:'Merchant connection could not be verified.'});}
});
router.get('/issues/:offer',requirePermission('products.view'),async(req,res)=>{
    if(!/^sw-v-[1-9]\d{0,19}$/.test(req.params.offer)) return res.sendStatus(400);
    try {res.json({issues:await client().issues(req.params.offer)});} catch {res.status(503).json({message:'Processing status unavailable.'});}
});
router.put('/variants/:id/review',requirePermission('products.update'),async(req,res)=>{
    let fields;
    if (!catalogId(req.params.id)) return res.sendStatus(400);
    try {fields=reviewFields(req.body);} catch {return res.status(400).json({message:'Invalid identifier evidence or variant dimensions.'});}
    try {
        await sequelize.transaction(async transaction=>{
            const variant=await ItemVariant.findByPk(req.params.id,{transaction,lock:true});
            if (!variant) throw Object.assign(new Error(),{status:404});
            // Update by variant primary key only. A GTIN owned by another SKU must raise a conflict.
            const [prior]=await sequelize.query('SELECT * FROM merchant_variant_reviews WHERE variant_id=? FOR UPDATE',{replacements:[variant.id],transaction});
            const values=[fields.gtin,fields.mpn,fields.evidence,JSON.stringify(fields.dimensions),req.user.id,variant.id];
            await sequelize.query(prior.length?'UPDATE merchant_variant_reviews SET gtin=?,mpn=?,evidence=?,dimensions_json=?,reviewed_by=?,reviewed_at=UTC_TIMESTAMP() WHERE variant_id=?':
                'INSERT INTO merchant_variant_reviews(gtin,mpn,evidence,dimensions_json,reviewed_by,variant_id,reviewed_at) VALUES(?,?,?,?,?,?,UTC_TIMESTAMP())',{replacements:values,transaction});
            await recordAuditLog({userId:req.user.id,action:'MERCHANT_IDENTIFIER_REVIEW',module:'products',entityType:'ItemVariant',entityId:variant.id,
                description:'Reviewed manufacturer identifiers and grouping',oldValues:prior[0] || null,newValues:fields,transaction});
        });
        res.json({success:true});
    } catch(error) {res.sendStatus(error.original?.code==='ER_DUP_ENTRY'?409:error.status || 503);}
});

const {
    merchantCatalog
} = require('../services/merchantCatalog');

const {
    loadApprovalQueue,
    selectApprovalEntries
} = require('../services/merchantIdentifierQueue');

const {
    validateApprovalBatch
} = require('../services/merchantIdentifierApproval');

function identifierApprovalEnabled() {
    return process.env
        .MERCHANT_IDENTIFIER_APPROVAL_ENABLED === 'true';
}

router.get(
    '/identifiers/queue',
    requirePermission('products.update'),
    async (req, res) => {
        if (!identifierApprovalEnabled()) {
            return res.json({
                enabled: false,
                candidates: []
            });
        }

        try {
            const queue = await loadApprovalQueue();

            const catalogue = await merchantCatalog({
                validateCrawl: false
            });

            const reviewed = new Set(
                catalogue
                    .filter(row =>
                        row.review?.identifier_review_present ||
                        row.review?.verified_identifiers?.gtin ||
                        row.review?.verified_identifiers?.mpn
                    )
                    .map(row =>
                        String(row.review.variant_id)
                    )
            );

            const candidates = queue
                .filter(row =>
                    !reviewed.has(String(row.variantId))
                )
                .map(row => ({
                    ...row,
                    requiresSpecificationCheck:
                        [53, 146, 147, 149, 150, 151].includes(
                            Number(row.variantId)
                        )
                }));

            res.json({
                enabled: true,
                candidates
            });
        } catch {
            res.status(503).json({
                message:
                    'Identifier approval queue unavailable.'
            });
        }
    }
);

router.post(
    '/identifiers/approve',
    requirePermission('products.update'),
    async (req, res) => {
        if (!identifierApprovalEnabled()) {
            return res.sendStatus(403);
        }

        let entries;

        try {
            const queue = await loadApprovalQueue();

            entries = selectApprovalEntries(
                queue,
                req.body?.selections
            );

            for (const entry of entries) {
                if ([53, 146, 147, 149, 150, 151].includes(
                    Number(entry.variantId)
                )) {
                    const selection =
                        req.body.selections.find(row =>
                            String(row.variantId) ===
                            String(entry.variantId)
                        );

                    if (
                        selection.specificationsConfirmed
                            !== true
                    ) {
                        return res.status(400).json({
                            message:
                                'Additional specification confirmation required.'
                        });
                    }
                }
            }
        } catch {
            return res.status(400).json({
                message:
                    'Invalid or outdated approval selection.'
            });
        }

        try {
            const approved = await sequelize.transaction(
                {
                    isolationLevel: 'SERIALIZABLE'
                },
                async transaction => {
                    const ids = entries
                        .map(row => String(row.variantId))
                        .sort((a, b) =>
                            BigInt(a) < BigInt(b) ? -1 :
                            BigInt(a) > BigInt(b) ? 1 : 0
                        );

                    for (const id of ids) {
                        if (!catalogId(id)) {
                            throw Object.assign(
                                new Error(),
                                {status: 400}
                            );
                        }

                        const variant =
                            await ItemVariant.findByPk(
                                id,
                                {
                                    transaction,
                                    lock: true
                                }
                            );

                        if (!variant) {
                            throw Object.assign(
                                new Error(),
                                {status: 409}
                            );
                        }
                    }

                    const catalogue =
                        await merchantCatalog({
                            transaction,
                            validateCrawl: false
                        });

                    const validation =
                        validateApprovalBatch(
                            entries,
                            catalogue
                        );

                    if (!validation.valid) {
                        throw Object.assign(
                            new Error(),
                            {
                                status: 409,
                                validation
                            }
                        );
                    }

                    for (
                        const result of validation.results
                    ) {
                        const fields = reviewFields(
                            result.fields
                        );

                        await sequelize.query(
                            `INSERT INTO merchant_variant_reviews
                            (
                                gtin,
                                mpn,
                                evidence,
                                dimensions_json,
                                reviewed_by,
                                variant_id,
                                reviewed_at
                            )
                            VALUES
                            (?,?,?,?,?,?,UTC_TIMESTAMP())`,
                            {
                                replacements: [
                                    fields.gtin,
                                    fields.mpn,
                                    fields.evidence,
                                    JSON.stringify(
                                        fields.dimensions
                                    ),
                                    req.user.id,
                                    result.variantId
                                ],
                                transaction
                            }
                        );

                        await recordAuditLog({
                            userId: req.user.id,
                            action:
                                'MERCHANT_IDENTIFIER_REVIEW',
                            module: 'products',
                            entityType: 'ItemVariant',
                            entityId: result.variantId,
                            description:
                                'Bulk-approved manufacturer identifier',
                            oldValues: null,
                            newValues: fields,
                            transaction
                        });
                    }

                    return validation.results.map(
                        row => row.variantId
                    );
                }
            );

            res.json({
                success: true,
                approved,
                count: approved.length
            });
        } catch (error) {
            if (error.validation) {
                return res.status(409).json({
                    message:
                        'Catalogue validation failed. No identifiers approved.',
                    rejected:
                        error.validation.results
                            .filter(row => !row.accepted)
                            .map(row => ({
                                variantId: row.variantId,
                                reason: row.reason
                            }))
                });
            }

            const conflict = [
                'ER_DUP_ENTRY',
                'ER_LOCK_DEADLOCK',
                'ER_LOCK_WAIT_TIMEOUT'
            ].includes(error.original?.code);

            res.sendStatus(
                conflict ? 409 : error.status || 503
            );
        }
    }
);

const {ItemImage}=require('../models');
const {
    validAssignment,
    assignedImage,
    suggestImage
}=require('../services/variantImageAssignments');

const {
    isValidUploadedImagePath
}=require('../utils/fileStorage');

function variantImagesEnabled() {
    return process.env.MERCHANT_VARIANT_IMAGES_ENABLED === 'true';
}

router.get(
    '/variants/:id/images',
    requirePermission('products.update'),
    async (req,res) => {
        res.set('Cache-Control','private, no-store');

        if (!variantImagesEnabled()) {
            return res.sendStatus(403);
        }

        if (!catalogId(req.params.id)) {
            return res.sendStatus(400);
        }

        try {
            const variant=await ItemVariant.findByPk(
                req.params.id,{raw:true}
            );

            if (!variant) return res.sendStatus(404);

            const images=await ItemImage.findAll({
                raw:true,
                where:{
                    item_id:variant.item_id,
                    is_active:true
                },
                order:[
                    ['is_primary','DESC'],
                    ['sort_order','ASC'],
                    ['id','ASC']
                ]
            });

            const valid=[];

            for (const image of images) {
                if (
                    validAssignment(variant,image) &&
                    await isValidUploadedImagePath(image.file_path)
                ) {
                    valid.push(image);
                }
            }

            const [assignments]=await sequelize.query(
                'SELECT variant_id,image_id FROM item_variant_image_assignments WHERE variant_id=?',
                {replacements:[variant.id]}
            );

            const current=assignedImage(
                variant,assignments[0],valid
            );

            const suggested=suggestImage(variant,valid);

            res.json({
                variantId:String(variant.id),
                assignedImageId:current
                    ? String(current.id) : null,
                suggestedImageId:suggested
                    ? String(suggested.id) : null,
                images:valid.map(image=>({
                    id:String(image.id),
                    altText:image.alt_text || '',
                    url:'https://api.southwest.lk/uploads/'+
                        image.file_path
                            .replace(/^\/?(?:uploads\/)?/,'')
                            .split('/')
                            .map(encodeURIComponent)
                            .join('/')
                }))
            });
        } catch {
            res.status(503).json({
                message:'Variant images unavailable.'
            });
        }
    }
);

router.put(
    '/variants/:id/image',
    requirePermission('products.update'),
    async (req,res) => {
        if (!variantImagesEnabled()) {
            return res.sendStatus(403);
        }

        const imageId=req.body?.imageId;

        if (
            !catalogId(req.params.id) ||
            (imageId!==null && !catalogId(imageId)) ||
            req.body?.confirmed!==true
        ) {
            return res.sendStatus(400);
        }

        try {
            await sequelize.transaction(async transaction=>{
                const variant=await ItemVariant.findByPk(
                    req.params.id,
                    {transaction,lock:true}
                );

                if (!variant) {
                    throw Object.assign(new Error(),{status:404});
                }

                const [prior]=await sequelize.query(
                    'SELECT * FROM item_variant_image_assignments WHERE variant_id=? FOR UPDATE',
                    {
                        replacements:[variant.id],
                        transaction
                    }
                );

                if (imageId===null) {
                    await sequelize.query(
                        'DELETE FROM item_variant_image_assignments WHERE variant_id=?',
                        {
                            replacements:[variant.id],
                            transaction
                        }
                    );
                } else {
                    const image=await ItemImage.findByPk(
                        imageId,{transaction,lock:true}
                    );

                    if (
                        !validAssignment(variant,image) ||
                        !await isValidUploadedImagePath(image.file_path)
                    ) {
                        throw Object.assign(
                            new Error(),{status:409}
                        );
                    }

                    await sequelize.query(
                        `INSERT INTO item_variant_image_assignments
                         (variant_id,image_id,verified_by,verified_at)
                         VALUES (?,?,?,UTC_TIMESTAMP())
                         ON DUPLICATE KEY UPDATE
                            image_id=VALUES(image_id),
                            verified_by=VALUES(verified_by),
                            verified_at=UTC_TIMESTAMP()`,
                        {
                            replacements:[
                                variant.id,image.id,req.user.id
                            ],
                            transaction
                        }
                    );
                }

                await recordAuditLog({
                    userId:req.user.id,
                    action:'VARIANT_IMAGE_ASSIGNMENT',
                    module:'products',
                    entityType:'ItemVariant',
                    entityId:variant.id,
                    description:'Updated verified variant image',
                    oldValues:prior[0] || null,
                    newValues:{image_id:imageId},
                    transaction
                });
            });

            res.json({success:true});
        } catch(error) {
            res.sendStatus(error.status || 503);
        }
    }
);

module.exports=router;
