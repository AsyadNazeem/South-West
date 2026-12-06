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
module.exports=router;
