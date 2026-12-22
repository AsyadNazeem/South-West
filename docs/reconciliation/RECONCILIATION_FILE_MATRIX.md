# File reconciliation matrix

All 293 changed or untracked stash paths are listed. “Same bytes” compares the recovered Git object to the authoritative production-source commit. The recovery column compares the actual reference file to its stash object without altering recovery. Tests and components kept from production are not deleted merely because recovery used an older index.

| File | Origin | Recovery | Decision | Reason |
|---|---|---|---|---|
| `.gitignore` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/.env.example` | Tracked | Same as stash | Production retained | Current production consent, measurement, HMAC or configuration behavior takes precedence. |
| `Backend/combo_checkout_final.txt` | Untracked | Same as stash | Archived development material | Context or obsolete release material; original stash retained. |
| `Backend/combo_cutover_context.txt` | Untracked | Same as stash | Archived development material | Context or obsolete release material; original stash retained. |
| `Backend/combo_final_activation.txt` | Untracked | Same as stash | Archived development material | Context or obsolete release material; original stash retained. |
| `Backend/combo_frontend_context.txt` | Untracked | Same as stash | Archived development material | Context or obsolete release material; original stash retained. |
| `Backend/combo_inventory_context.txt` | Untracked | Same as stash | Archived development material | Context or obsolete release material; original stash retained. |
| `Backend/combo_product_wizard.txt` | Untracked | Same as stash | Archived development material | Context or obsolete release material; original stash retained. |
| `Backend/combo_ui_redesign_context.txt` | Untracked | Same as stash | Archived development material | Context or obsolete release material; original stash retained. |
| `Backend/package-lock.json` | Tracked | Same as stash | Production retained | Keep synchronized dependency resolution; no dependency change needed for the integrated features. |
| `Backend/package.json` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/scripts/auditMetaCatalogImages.js` | Untracked | Same as stash | Diagnostic redesigned | Database, HTTP or write-capable script excluded. Safe CSV aggregate functionality recovered in offline diagnostic. |
| `Backend/scripts/diagnoseMetaCatalog.js` | Untracked | Same as stash | Diagnostic redesigned | Database, HTTP or write-capable script excluded. Safe CSV aggregate functionality recovered in offline diagnostic. |
| `Backend/scripts/extract-sri-lanka-postcodes.swift` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/scripts/import-sri-lanka-postcodes.py` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/scripts/meta-catalog-image-worker.js` | Untracked | Same as stash | Production retained | Reviewed production version retained; no independently verified, needed recovery behavior. |
| `Backend/scripts/meta-purchase-outbox.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/scripts/prepareMetaCatalogImages.js` | Untracked | Same as stash | Diagnostic redesigned | Database, HTTP or write-capable script excluded. Safe CSV aggregate functionality recovered in offline diagnostic. |
| `Backend/scripts/previewMetaCatalog.js` | Untracked | Same as stash | Diagnostic redesigned | Database, HTTP or write-capable script excluded. Safe CSV aggregate functionality recovered in offline diagnostic. |
| `Backend/scripts/replay-combo-migrations.sh` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/scripts/run-combo-disposable-mysql.sh` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/scripts/testMetaCatalogEndpoint.js` | Untracked | Same as stash | Diagnostic redesigned | Database, HTTP or write-capable script excluded. Safe CSV aggregate functionality recovered in offline diagnostic. |
| `Backend/scripts/validateMetaCatalogCsv.py` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/app.js` | Tracked | Same as stash | Production retained | Retain production admission, reservations, order email, rendering or fixture coverage; recovery predates the deployed hotfixes. |
| `Backend/src/config/comboOfferPermissions.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/config/metaCatalogWorkerGate.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/controllers/comboOfferController.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/controllers/customerAddressController.js` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/controllers/customerCartController.js` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/controllers/customerCheckoutController.js` | Tracked | Same as stash | Production retained | Retain production admission, reservations, order email, rendering or fixture coverage; recovery predates the deployed hotfixes. |
| `Backend/src/controllers/customerOrderController.js` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/controllers/deliveryController.js` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/controllers/discountCampaignController.js` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/controllers/discountCampaignCountdownController.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/controllers/guestCheckoutController.js` | Tracked | Same as stash | Production retained | Retain production admission, reservations, order email, rendering or fixture coverage; recovery predates the deployed hotfixes. |
| `Backend/src/controllers/guestOrderTrackingController.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/controllers/homepageSectionController.js` | Tracked | Same as stash | Production retained | Retain production admission, reservations, order email, rendering or fixture coverage; recovery predates the deployed hotfixes. |
| `Backend/src/controllers/inventoryLocationController.js` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/controllers/inventoryStockController.js` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/controllers/inventoryStockMovementController.js` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/controllers/invoiceController.js` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/controllers/orderController.js` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/controllers/orderDocumentController.js` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/controllers/orderStatusController.js` | Tracked | Same as stash | Production retained | Retain production admission, reservations, order email, rendering or fixture coverage; recovery predates the deployed hotfixes. |
| `Backend/src/controllers/storeProductController.js` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/data/sri-lanka-postcodes.json` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/middleware/uploadMiddleware.js` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/migrations/20261217150000-create-combo-offers.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/migrations/20261217160000-add-combo-authoring-permissions.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/migrations/20261217161000-allow-atomic-combo-component-reordering.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/migrations/20261217162000-add-combo-homepage-placement.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/migrations/20261217163000-add-combo-variant-image.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/migrations/20261217164000-create-combo-cart-lines.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/migrations/20261217165000-add-combo-packaging-weight.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/migrations/20261217166000-create-combo-order-snapshots.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/migrations/20261217167000-create-combo-card-reservation-components.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/migrations/20261217170000-create-combo-card-general-release-events.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/migrations/20261217171000-grant-admin-combo-draft-permissions.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/migrations/20261217172000-create-independent-combo-inventory.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/migrations/20261219190000-add-discount-campaign-countdown.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/migrations/20261219195000-register-combo-homepage-section.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/migrations/20261220120000-create-meta-purchase-outbox.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/models/ComboCartLine.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/models/ComboCartLineSelection.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/models/ComboOffer.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/models/ComboOfferImage.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/models/ComboOfferItem.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/models/ComboOfferItemVariant.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/models/ComboOrderComponent.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/models/ComboOrderLine.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/models/ComboStockAllocation.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/models/ComboStockAllocationEvent.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/models/DiscountCampaign.js` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/routes/comboOfferRoutes.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/routes/discountCampaignRoutes.js` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/routes/guestCheckoutRoutes.js` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/routes/metaCatalogRoutes.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/routes/metaCatalogStaticRoutes.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/routes/postcodeRoutes.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/routes/publicComboOfferRoutes.js` | Untracked | Same as stash | Production retained | Retain production admission, reservations, order email, rendering or fixture coverage; recovery predates the deployed hotfixes. |
| `Backend/src/services/checkoutQuotation.js` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/services/comboCardReservations.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/services/comboCart.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/services/comboCartAvailability.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/services/comboCartProtection.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/services/comboCheckout.js` | Untracked | Same as stash | Production retained | Retain production admission, reservations, order email, rendering or fixture coverage; recovery predates the deployed hotfixes. |
| `Backend/src/services/comboCheckoutGate.js` | Untracked | Same as stash | Production retained | Retain production admission, reservations, order email, rendering or fixture coverage; recovery predates the deployed hotfixes. |
| `Backend/src/services/comboCheckoutWeight.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/services/comboInventory.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/services/comboOfferAuthoring.js` | Untracked | Same as stash | Production retained | Retain production admission, reservations, order email, rendering or fixture coverage; recovery predates the deployed hotfixes. |
| `Backend/src/services/comboOfferCatalogue.js` | Untracked | Same as stash | Semantic integration | Selective SEO, catalogue publication or fixture changes reviewed against the production source. |
| `Backend/src/services/comboOfferConfiguration.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/services/comboOfferImages.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/services/comboOfferPricing.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/services/comboStockAllocation.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/services/discountCampaignService.js` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/services/emailService.js` | Tracked | Same as stash | Production retained | Retain production admission, reservations, order email, rendering or fixture coverage; recovery predates the deployed hotfixes. |
| `Backend/src/services/gatewayReplacement.js` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/services/gatewaySettlementService.js` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/services/gatewayStockReservationService.js` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/services/inventoryReportService.js` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/services/invoicePdfService.js` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/services/invoicePresentationService.js` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/services/merchantCatalog.js` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/services/metaCatalog.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/services/metaCatalogCsv.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/services/metaCatalogGuard.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/services/metaCatalogImageMapping.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/services/metaCatalogImagePreparation.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/services/metaCatalogImages.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/services/metaCatalogStaticFeed.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/services/metaPurchase.js` | Untracked | Same as stash | Production retained | Current production consent, measurement, HMAC or configuration behavior takes precedence. |
| `Backend/src/services/orderPresentation.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/services/stockAvailability.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/tests/comboCartAvailability.test.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/tests/comboCheckout.test.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/tests/comboInventoryConsumers.mysql.test.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/tests/comboOfferAdmin.mysql.test.js` | Untracked | Same as stash | Production retained | Retain production admission, reservations, order email, rendering or fixture coverage; recovery predates the deployed hotfixes. |
| `Backend/src/tests/comboOfferCatalogue.mysql.test.js` | Untracked | Same as stash | Semantic integration | Selective SEO, catalogue publication or fixture changes reviewed against the production source. |
| `Backend/src/tests/comboStockAllocation.mysql.test.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/tests/customerCheckoutController.variant.test.js` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/tests/customerMediaResponseMetadata.test.js` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/tests/discountCampaignCategoryHierarchy.test.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/tests/discountCampaignSchedule.test.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/tests/discountCampaignService.test.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/tests/fixtures/comboAcceptanceBrowser.mjs` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/tests/fixtures/comboAdminBrowser.mjs` | Untracked | Same as stash | Production retained | Retain production admission, reservations, order email, rendering or fixture coverage; recovery predates the deployed hotfixes. |
| `Backend/src/tests/fixtures/comboCardCheckout.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/tests/fixtures/comboCartBrowser.mjs` | Untracked | Same as stash | Semantic integration | Selective SEO, catalogue publication or fixture changes reviewed against the production source. |
| `Backend/src/tests/fixtures/comboCatalogueBrowser.mjs` | Untracked | Same as stash | Semantic integration | Selective SEO, catalogue publication or fixture changes reviewed against the production source. |
| `Backend/src/tests/fixtures/comboCheckoutBrowser.mjs` | Untracked | Same as stash | Semantic integration | Selective SEO, catalogue publication or fixture changes reviewed against the production source. |
| `Backend/src/tests/fixtures/comboConfigurationBrowser.mjs` | Untracked | Same as stash | Production retained | Current fixture assertions retained. |
| `Backend/src/tests/fixtures/comboOrderPresentation.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/tests/fixtures/comboOrderPresentationBrowser.mjs` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/tests/fixtures/independentComboBrowser.mjs` | Untracked | Same as stash | Production retained | Retain production admission, reservations, order email, rendering or fixture coverage; recovery predates the deployed hotfixes. |
| `Backend/src/tests/fixtures/independentComboCheckout.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/tests/gatewayCheckoutLifecycle.mysql.test.js` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/tests/gatewayMetaPurchase.mysql.test.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/tests/metaCatalog.test.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/tests/metaCatalogCsv.test.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/tests/metaCatalogGuard.test.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/tests/metaCatalogImageMapping.test.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/tests/metaCatalogImagePreparation.test.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/tests/metaCatalogImages.test.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/tests/metaCatalogMinimum.test.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/tests/metaCatalogRoutes.test.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/tests/metaCatalogStaticFeed.test.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/tests/metaCatalogWorkerGate.test.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/tests/metaPurchase.test.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/tests/sriLankanAddress.test.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/tests/variantCartReview.test.js` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/utils/campaignCategoryHierarchy.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/utils/discountCampaignSchedule.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/utils/fileStorage.js` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/utils/sriLankanAddress.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/utils/storeProductListingQuery.js` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Backend/src/warranty/claims.js` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Admin/src/api/comboOfferApi.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Admin/src/components/layout/Sidebar.vue` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Admin/src/components/marketing/CampaignCountdownSettings.vue` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Admin/src/pages/inventory/CreateInventoryStockMovement.vue` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Admin/src/pages/marketing/DiscountCampaignForm.vue` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Admin/src/pages/marketing/DiscountCampaigns.vue` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Admin/src/pages/marketing/combo/ComboImages.vue` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Admin/src/pages/marketing/combo/ComboOfferWorkspace.vue` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Admin/src/pages/marketing/combo/ComboOffers.vue` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Admin/src/pages/marketing/combo/ComboPreview.vue` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Admin/src/pages/marketing/combo/ComboProducts.vue` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Admin/src/pages/marketing/combo/ComboReview.vue` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Admin/src/pages/marketing/combo/ComboVariants.vue` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Admin/src/pages/marketing/combo/IndependentComboStock.vue` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Admin/src/pages/marketing/combo/comboAdmin.css` | Untracked | Same as stash | Production retained | Retain production admission, reservations, order email, rendering or fixture coverage; recovery predates the deployed hotfixes. |
| `Frontend/Admin/src/pages/marketing/combo/comboHelpers.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Admin/src/pages/marketing/combo/comboHelpers.test.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Admin/src/pages/sales/InvoiceDetails.vue` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Admin/src/pages/sales/OrderDetails.vue` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Admin/src/pages/website/HomepageSections.vue` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Admin/src/router/index.js` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/index.html` | Tracked | Same as stash | Semantic integration | Selective SEO, catalogue publication or fixture changes reviewed against the production source. |
| `Frontend/Customer/package-lock.json` | Tracked | Same as stash | Production retained | Keep synchronized dependency resolution; no dependency change needed for the integrated features. |
| `Frontend/Customer/package.json` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/production.env.example` | Tracked | Same as stash | Production retained | Current production consent, measurement, HMAC or configuration behavior takes precedence. |
| `Frontend/Customer/public/.htaccess` | Tracked | Same as stash | Semantic integration | Selective SEO, catalogue publication or fixture changes reviewed against the production source. |
| `Frontend/Customer/public/landing-route.php` | Tracked | Same as stash | Semantic integration | Selective SEO, catalogue publication or fixture changes reviewed against the production source. |
| `Frontend/Customer/public/meta-measurement.html` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/public/meta-measurement.js` | Untracked | Same as stash | Production retained | Current production consent, measurement, HMAC or configuration behavior takes precedence. |
| `Frontend/Customer/public/sitemap.xml` | Tracked | Same as stash | Generated | Rebuild against a verified catalogue. Archived sitemap not restored. |
| `Frontend/Customer/public/storefront-seo-route.php` | Untracked | Same as stash | Recovered implementation | Selective SEO, catalogue publication or fixture changes reviewed against the production source. |
| `Frontend/Customer/scripts/generate-sitemap.mjs` | Tracked | Same as stash | Semantic integration | Selective SEO, catalogue publication or fixture changes reviewed against the production source. |
| `Frontend/Customer/scripts/home_catalogue.py` | Untracked | Same as stash | Recovered implementation | Selective SEO, catalogue publication or fixture changes reviewed against the production source. |
| `Frontend/Customer/scripts/homepageStructuredData.mjs` | Tracked | Same as stash | Semantic integration | Selective SEO, catalogue publication or fixture changes reviewed against the production source. |
| `Frontend/Customer/scripts/landingPages.mjs` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/scripts/product_seo_recovery.py` | Tracked | Same as stash | Semantic integration | Selective SEO, catalogue publication or fixture changes reviewed against the production source. |
| `Frontend/Customer/scripts/refresh-product-seo.py` | Tracked | Same as stash | Semantic integration | Selective SEO, catalogue publication or fixture changes reviewed against the production source. |
| `Frontend/Customer/scripts/render-information.mjs` | Tracked | Same as stash | Semantic integration | Selective SEO, catalogue publication or fixture changes reviewed against the production source. |
| `Frontend/Customer/scripts/shop_crawl.py` | Tracked | Same as stash | Semantic integration | Selective SEO, catalogue publication or fixture changes reviewed against the production source. |
| `Frontend/Customer/src/App.vue` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/assets/styles/product-card-actions.css` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/components/AnalyticsConsent.vue` | Tracked | Same as stash | Production retained | Current production consent, measurement, HMAC or configuration behavior takes precedence. |
| `Frontend/Customer/src/components/CheckoutAddressForm.vue` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/components/InformationPageLayout.vue` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/components/PostalCodeInput.vue` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/components/SearchableSelect.vue` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/components/combo/ComboCartItem.vue` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/components/combo/ComboComponentInfo.vue` | Untracked | Same as stash | Production retained | Retain production admission, reservations, order email, rendering or fixture coverage; recovery predates the deployed hotfixes. |
| `Frontend/Customer/src/components/combo/ComboConfigurator.vue` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/components/combo/ComboOfferCard.vue` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/components/combo/ComboOfferImage.vue` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/components/combo/ComboPurchasedLine.vue` | Untracked | Same as stash | Production retained | Retain production admission, reservations, order email, rendering or fixture coverage; recovery predates the deployed hotfixes. |
| `Frontend/Customer/src/components/combo/ComboSearchResults.vue` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/components/combo/ComboVariantPicker.vue` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/components/combo/ComboWishlistButton.vue` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/components/combo/SimilarOffers.vue` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/components/home/HomeCampaignCountdown.vue` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/components/home/HomeCategoryRails.vue` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/components/home/HomeComboOffers.vue` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/components/products/ProductCard.vue` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/components/products/SimilarProducts.vue` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/layouts/AppHeader.vue` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/layouts/ProductCategoryNav.vue` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/main.js` | Tracked | Same as stash | Semantic integration | Selective SEO, catalogue publication or fixture changes reviewed against the production source. |
| `Frontend/Customer/src/pages/Brands.vue` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/pages/Cart.vue` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/pages/Categories.vue` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/pages/Checkout.vue` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/pages/ComboOfferDetails.vue` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/pages/ComboOffers.vue` | Untracked | Same as stash | Semantic integration | Selective SEO, catalogue publication or fixture changes reviewed against the production source. |
| `Frontend/Customer/src/pages/GuestCheckoutAddress.vue` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/pages/GuestOrderTracking.vue` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/pages/Home.vue` | Tracked | Same as stash | Semantic integration | Selective SEO, catalogue publication or fixture changes reviewed against the production source. |
| `Frontend/Customer/src/pages/PaymentResult.vue` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/pages/ProductDetails.vue` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/pages/StoreLanding.vue` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/pages/account/AddressBook.vue` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/pages/account/MyOrders.vue` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/pages/account/Wishlist.vue` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/pages/auth/GoogleCallback.vue` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/pages/auth/Login.vue` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/pages/auth/Register.vue` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/pages/footer/ContactUs.vue` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/pages/footer/PrivacyPolicy.vue` | Tracked | Same as stash | Production retained | Current production consent, measurement, HMAC or configuration behavior takes precedence. |
| `Frontend/Customer/src/router/index.js` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/services/analytics.js` | Tracked | Same as stash | Production retained | Current production consent, measurement, HMAC or configuration behavior takes precedence. |
| `Frontend/Customer/src/services/api.js` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/services/comboCart.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/services/comboCatalogue.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/services/comboWishlist.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/services/gatewayPayment.js` | Tracked | Same as stash | Production retained | Reviewed production version retained; no independently verified, needed recovery behavior. |
| `Frontend/Customer/src/services/gatewayPaymentFlow.js` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/services/gatewayReturnVerification.test.mjs` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/services/metaPixel.js` | Untracked | Same as stash | Production retained | Current production consent, measurement, HMAC or configuration behavior takes precedence. |
| `Frontend/Customer/src/style.css` | Tracked | Same as stash | Semantic integration | Selective SEO, catalogue publication or fixture changes reviewed against the production source. |
| `Frontend/Customer/src/utils/colorSwatch.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/utils/comboCatalogue.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/utils/homeIntroduction.js` | Untracked | Same as stash | Recovered implementation | Selective SEO, catalogue publication or fixture changes reviewed against the production source. |
| `Frontend/Customer/src/utils/landingPage.js` | Tracked | Same as stash | Semantic integration | Selective SEO, catalogue publication or fixture changes reviewed against the production source. |
| `Frontend/Customer/src/utils/postcodeLookup.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/src/utils/sriLankanAddress.js` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/tests/comboCatalogue.test.mjs` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/tests/informationPages.test.mjs` | Tracked | Same as stash | Semantic integration | Selective SEO, catalogue publication or fixture changes reviewed against the production source. |
| `Frontend/Customer/tests/seoAnalytics.test.mjs` | Tracked | Same as stash | Production retained | Current production consent, measurement, HMAC or configuration behavior takes precedence. |
| `Frontend/Customer/tests/servingSeo.test.mjs` | Tracked | Same as stash | Semantic integration | Selective SEO, catalogue publication or fixture changes reviewed against the production source. |
| `Frontend/Customer/tests/shopPagination-browser.test.mjs` | Tracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `Frontend/Customer/tests/shop_publication_test.py` | Tracked | Same as stash | Semantic integration | Selective SEO, catalogue publication or fixture changes reviewed against the production source. |
| `Frontend/Customer/tests/storefrontSeoCompletion.test.mjs` | Untracked | Same as stash | Recovered implementation | Selective SEO, catalogue publication or fixture changes reviewed against the production source. |
| `Frontend/Customer/tools/customer_release.py` | Tracked | Same as stash | Semantic integration | Selective SEO, catalogue publication or fixture changes reviewed against the production source. |
| `Frontend/Customer/tools/hosting_config.py` | Tracked | Same as stash | Semantic integration | Selective SEO, catalogue publication or fixture changes reviewed against the production source. |
| `Frontend/Customer/tools/tests/test_variant_inventory.py` | Tracked | Same as stash | Semantic integration | Selective SEO, catalogue publication or fixture changes reviewed against the production source. |
| `docs/Standard_Specifications_Review.xlsx` | Untracked | Not read | Private or unverified | Review spreadsheet has no demonstrated application dependency. |
| `docs/combo-independent-inventory.md` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `docs/combo-offers-phase-11a.md` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `docs/combo-offers-phase-11b-card-implementation.md` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `docs/combo-offers-phase-11b.md` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `docs/combo-offers-phase-11c.md` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `docs/combo-offers-phase-3.md` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `docs/combo-offers-phase-4.md` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `docs/combo-offers-phase-5.md` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `docs/combo-offers-phase-6.md` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `docs/meta-capi-release.md` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `docs/meta-pixel-release.md` | Untracked | Same as stash | Same bytes | Already integrated; file content matches authoritative production source. |
| `docs/seo/SEO_COMBO_REGRESSION_REPORT.md` | Untracked | Same as stash | Recovered documentation | Historical evidence only. Production settings and final status come from reconciliation. |
| `docs/seo/SEO_FINAL_ACCEPTANCE_REPORT.md` | Untracked | Same as stash | Recovered documentation | Historical evidence only. Production settings and final status come from reconciliation. |
| `docs/seo/SEO_GATEWAY_CHECKSUM_AUDIT.md` | Untracked | Same as stash | Recovered documentation | Historical evidence only. Production settings and final status come from reconciliation. |
| `docs/seo/SEO_IMPLEMENTATION_REPORT.md` | Untracked | Same as stash | Recovered documentation | Historical evidence only. Production settings and final status come from reconciliation. |
| `docs/seo/SEO_LITESPEED_REHEARSAL.md` | Untracked | Same as stash | Recovered documentation | Historical evidence only. Production settings and final status come from reconciliation. |
| `docs/seo/SEO_MAINTENANCE_GUIDE.md` | Untracked | Same as stash | Recovered documentation | Historical evidence only. Production settings and final status come from reconciliation. |
| `docs/seo/SEO_PERFORMANCE_REPORT.md` | Untracked | Same as stash | Recovered documentation | Historical evidence only. Production settings and final status come from reconciliation. |
| `docs/seo/SEO_PHASE_3_PRODUCTION_COMPATIBILITY.md` | Untracked | Same as stash | Recovered documentation | Historical evidence only. Production settings and final status come from reconciliation. |
| `docs/seo/SEO_PRODUCTION_DEPLOYMENT.md` | Untracked | Same as stash | Recovered documentation | Historical evidence only. Production settings and final status come from reconciliation. |
| `docs/seo/SEO_REGRESSION_TEST_REPORT.md` | Untracked | Same as stash | Recovered documentation | Historical evidence only. Production settings and final status come from reconciliation. |
| `docs/seo/SEO_RELEASE_BLOCKER_RESOLUTION.md` | Untracked | Same as stash | Recovered documentation | Historical evidence only. Production settings and final status come from reconciliation. |
| `docs/seo/SEO_ROLLBACK_GUIDE.md` | Untracked | Same as stash | Recovered documentation | Historical evidence only. Production settings and final status come from reconciliation. |
| `docs/seo/SEO_SEARCH_CONSOLE_CHECKLIST.md` | Untracked | Same as stash | Recovered documentation | Historical evidence only. Production settings and final status come from reconciliation. |

## Totals

- Archived development material: 7
- Diagnostic redesigned: 5
- Generated: 1
- Private or unverified: 1
- Production retained: 30
- Recovered documentation: 13
- Recovered implementation: 4
- Same bytes: 207
- Semantic integration: 25
