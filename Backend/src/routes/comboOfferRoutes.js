'use strict';

const router = require('express').Router();
const auth = require('../middleware/authMiddleware');
const { requirePermission } = require('../middleware/requirePermission');
const { uploadComboOfferImage } = require('../middleware/uploadMiddleware');
const controller = require('../controllers/comboOfferController');
const author = action => requirePermission(`combo_offers.${action}`);

router.use(auth);
router.get('/', author('view'), controller.list);
router.post('/', author('create'), controller.create);
router.get('/products', author('view'), controller.products);
router.get('/products/:itemId/variants', author('view'), controller.variants);
router.get('/:id', author('view'), controller.get);
router.patch('/:id', author('update'), controller.update);
router.post('/:id/duplicate', author('view'), author('create'), controller.duplicate);
router.get('/:id/readiness', author('view'), controller.readiness);
router.patch('/:id/status', author('publish'), controller.status);
router.post('/:id/archive', author('archive'), controller.archive);
router.post('/:id/components', author('update'), controller.addComponent);
router.put('/:id/components/order', author('update'), controller.reorderComponents);
router.delete('/:id/components/:componentId', author('update'), controller.removeComponent);
router.put('/:id/components/:componentId/variants', author('update'), controller.setVariants);
router.post('/:id/pricing-preview', author('view'), controller.price);
router.get('/:id/stock/events', author('view'), requirePermission('inventory.view'), controller.stockHistory);
router.post('/:id/stock/adjustments', author('update'), requirePermission('inventory.view'), requirePermission('inventory.update'), controller.adjustStock);
router.get('/:id/inventory', author('view'), requirePermission('inventory.view'), controller.inventory);
router.get('/:id/allocations/:allocationId/events', author('view'), requirePermission('inventory.view'), controller.history);
router.post('/:id/allocations', author('allocate_stock'), requirePermission('inventory.update'), controller.allocate);
router.post('/:id/images', author('update'), uploadComboOfferImage, controller.uploadImage);
router.put('/:id/images/order', author('update'), controller.reorderImages);
router.put('/:id/images/:imageId/cover', author('update'), controller.selectCover);
router.patch('/:id/images/:imageId', author('update'), controller.updateImage);
router.delete('/:id/images/:imageId', author('update'), controller.deleteImage);
router.get('/:id/images/:imageId/content', author('view'), controller.imageContent);

module.exports = router;
