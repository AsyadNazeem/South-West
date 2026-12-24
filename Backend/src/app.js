const { sandboxEmailsDisabled } = require('./config/sandboxEmailGate');
const express = require("express");
const cors = require("cors");
require("dotenv").config();

const {
    assertStagingRuntimeConfiguration,
    assertStagingAuthenticationSecrets,
    requiresStagingProtection
} = require('./config/stagingEnvironment');

const {
    verifyStagingDatabaseIdentity
} = require('./config/stagingDatabaseIdentity');

const {
    verifyStagingFilesystemIdentity
} = require('./config/stagingFilesystemIdentity');

const stagingStartupRequired = requiresStagingProtection();

if (stagingStartupRequired) {
    assertStagingRuntimeConfiguration();
    assertStagingAuthenticationSecrets();
    verifyStagingFilesystemIdentity();
}

const { UPLOAD_ROOT } = require('./utils/fileStorage');

const { getPublicBanners } = require('./controllers/homepageBannerController');


const sequelize = require("./config/database");
const authRoutes = require("./routes/authRoutes");
const customerRoutes = require("./routes/customerRoutes");
const userRoutes = require('./routes/userRoutes');
const roleRoutes = require('./routes/roleRoutes');
const customerAddressRoutes = require("./routes/customerAddressRoutes");
const deliveryDistrictRoutes = require("./routes/deliveryDistrictRoutes");
const deliveryAreaRoutes = require("./routes/deliveryAreaRoutes");
const permissionRoutes = require('./routes/permissionRoutes');
const rolePermissionRoutes = require('./routes/rolePermissionRoutes');
const itemRoutes = require('./routes/itemRoutes');
const bulkProductImportRoutes = require('./routes/bulkProductImportRoutes');
const itemPriceRoutes = require('./routes/itemPriceRoutes');
const itemSpecificationRoutes = require('./routes/itemSpecificationRoutes');
const itemTypeSpecificationRoutes = require('./routes/itemTypeSpecificationRoutes');
const itemSpecificationValueRoutes = require('./routes/itemSpecificationValueRoutes');
const inventoryLocationRoutes = require('./routes/inventoryLocationRoutes');
const inventoryStockRoutes = require('./routes/inventoryStockRoutes');
const inventoryStockMovementRoutes = require('./routes/inventoryStockMovementRoutes');
const goodsReceiptRoutes = require('./routes/goodsReceiptRoutes');
const goodsReceiptItemRoutes = require('./routes/goodsReceiptItemRoutes');
const purchaseOrderRoutes = require('./routes/purchaseOrderRoutes');
const supplierRoutes = require('./routes/supplierRoutes');
const purchaseOrderItemRoutes = require('./routes/purchaseOrderItemRoutes');
const brandRoutes = require('./routes/brandRoutes');
const unitRoutes = require('./routes/unitRoutes');
const cartRoutes = require('./routes/cartRoutes');
const cartItemRoutes = require('./routes/cartItemRoutes');
const categoryRoutes = require('./routes/categoryRoutes');
const deliveryRoutes = require('./routes/deliveryRoutes');
const orderRoutes = require('./routes/orderRoutes');
const deliveryStatusHistoryRoutes = require('./routes/deliveryStatusHistoryRoutes');
const invoiceRoutes = require('./routes/invoiceRoutes');
const itemImageRoutes = require('./routes/itemImageRoutes');
const notificationRoutes = require('./routes/notificationRoutes');
const notificationPreferenceRoutes = require('./routes/notificationPreferenceRoutes');
const oauthAccountRoutes = require('./routes/oauthAccountRoutes');
const paymentRoutes = require('./routes/paymentRoutes');
const orderAddressRoutes = require('./routes/orderAddressRoutes')
const orderItemRoutes = require('./routes/orderItemRoutes');
const orderPromotionRoutes = require('./routes/orderPromotionRoutes');
const promotionRoutes = require('./routes/promotionRoutes');
const promotionCategoryRoutes = require('./routes/promotionCategoryRoutes');
const promotionItemRoutes = require('./routes/promotionItemRoutes');
const productReviewRoutes = require('./routes/productReviewRoutes');
const userRoleRoutes = require('./routes/userRoleRoutes');
const userSessionRoutes = require('./routes/userSessionRoutes');
const wishlistRoutes = require('./routes/wishlistRoutes');
const dashboardRoutes = require('./routes/dashboardRoutes');
const customerAddressListRoutes = require('./routes/customerAddressListRoutes');
const itemTypeRoutes = require('./routes/itemTypeRoutes');
const warrantyRoutes = require('./routes/warrantyRoutes');
const customerAuthRoutes = require("./routes/customerAuthRoutes");
const customerCartRoutes = require('./routes/customerCartRoutes');
const customerCheckoutRoutes = require('./routes/customerCheckoutRoutes');
const guestCheckoutRoutes = require('./routes/guestCheckoutRoutes');
const customerOrderRoutes = require('./routes/customerOrderRoutes');
const auditLogRoutes = require('./routes/auditLogRoutes');

const customerSelfAddressRoutes = require('./routes/customerSelfAddressRoutes');
const myNotificationRoutes = require('./routes/myNotificationRoutes');
const myNotificationPreferenceRoutes = require('./routes/myNotificationPreferenceRoutes');
const storeCategoryRoutes = require('./routes/storeCategoryRoutes');
const storeProductRoutes = require('./routes/storeProductRoutes');
const socialPreviewRoutes = require('./routes/socialPreviewRoutes');
const customerWishlistRoutes = require('./routes/customerWishlistRoutes');
const homepageBannerRoutes = require('./routes/homepageBannerRoutes');
const publicHomepageBannerRoutes = require('./routes/publicHomepageBannerRoutes');
const homepageSectionRoutes = require('./routes/homepageSectionRoutes');
const publicHomepageSectionRoutes = require('./routes/publicHomepageSectionRoutes');
const publicFaqRoutes = require('./routes/publicFaqRoutes');
const faqRoutes = require('./routes/faqRoutes');
const contactInformationRoutes = require('./routes/contactInformationRoutes');
const stockConfirmationRoutes = require('./routes/stockConfirmationRoutes');
const publicContactInformationRoutes = require('./routes/publicContactInformationRoutes');
const customerProductReviewRoutes = require('./routes/customerProductReviewRoutes');

const discountCampaignRoutes = require('./routes/discountCampaignRoutes');
const campaignFrameRoutes = require('./routes/campaignFrameRoutes');
const websiteThemeRoutes = require('./routes/websiteThemeRoutes');
const websiteThemeAdminRoutes = require('./routes/websiteThemeAdminRoutes');
const { syncWebsiteThemes } = require('./services/websiteThemeRegistryService');
const storeBrandRoutes = require('./routes/storeBrandRoutes');
const itemPaymentPriceRoutes = require('./routes/itemPaymentPriceRoutes');

const reportRoutes = require('./routes/reportRoutes');

const app = express();

const { trace: webhookTrace } =
    require('./utils/payableWebhookDiagnostics');

app.use((req, res, next) => {
    if (req.method === 'POST' &&
        req.path === '/api/gateway/webhooks/payment') {

        webhookTrace('WEBHOOK_RECEIVED');

        res.once('finish', () => {
            webhookTrace(
                'WEBHOOK_RESPONSE',
                process.env,
                res.statusCode
            );
        });

        res.once('close', () => {
            if (!res.writableFinished) {
                webhookTrace('WEBHOOK_CONNECTION_CLOSED');
            }
        });
    }

    next();
});

// Central gateway composition boundary.
// Provider dispatch remains disabled pending acceptance.
const gatewayRouters = require(
    './services/gatewayRouterFactory'
).createGatewayRouters({
    env: process.env,
    models: require('./models'),
    customerAuth: require('./middleware/customerAuthMiddleware'),
    authenticate: require('./middleware/authMiddleware'),
    requirePermission:
        require('./middleware/requirePermission').requirePermission
    // No provider transport is supplied.
    // Customer payment dispatch remains disabled.
});

// Trust the single reverse proxy used by the hosting environment.
app.set('trust proxy', 1);


const defaultCorsOrigins = process.env.NODE_ENV === 'production'
  ? ['https://southwest.lk', 'https://admin.southwest.lk']
  : ['http://localhost:5173', 'http://localhost:5174'];

const allowedCorsOrigins = (
  process.env.CORS_ORIGINS || defaultCorsOrigins.join(',')
)
  .split(',')
  .map((origin) => origin.trim().replace(/\/$/, ''))
  .filter(Boolean);

app.use(cors({
  origin(origin, callback) {
    // Requests without an Origin header include server-to-server and CLI requests.
    if (!origin) return callback(null, true);

    const normalizedOrigin = origin.replace(/\/$/, '');

    if (allowedCorsOrigins.includes(normalizedOrigin)) {
      return callback(null, true);
    }

    return callback(new Error('Origin not allowed by CORS'));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
  allowedHeaders: [
    'Content-Type',
    'Authorization',
    'Idempotency-Key',
    'X-Meta-Advertising-Grant',
    'X-Guest-Checkout-Token',
    'X-Gateway-Recovery-Token',
    'X-User-Activity-At'
  ]
}));


app.use(express.json({
    limit: '100kb',
    verify(req, res, buffer, encoding) {
        if (req.method === 'POST' &&
            req.path === '/api/gateway/webhooks/payment') {
            req.payableRawBody = Buffer.from(buffer);
            req.payableBodyEncoding = encoding;
            webhookTrace('JSON_BODY_CAPTURED');
        }
    }
}));

app.use((req, res, next) => {
    if (
        process.env.NODE_ENV !== 'production' ||
        process.env.REQUEST_LOGGING_ENABLED === 'true'
    ) {
        console.log(`[REQUEST] ${req.method} ${req.path}`);
    }
    next();
});

// Routes
app.get("/", (req, res) => {
    res.json({
        message: "South West Backend is running",
    });
});

const path = require('path');

app.use("/api/auth", authRoutes);
app.use("/api/customers", customerRoutes);
app.use('/api/users', userRoutes);
app.use('/api/roles', roleRoutes);
app.use("/api/customers", customerAddressRoutes);
const metaPurchase = require('./services/metaPurchase');
metaPurchase.consentRoutes(app, sequelize);

app.use('/api/postcodes', require('./routes/postcodeRoutes'));
app.use("/api/delivery-districts", deliveryDistrictRoutes);
app.use("/api/delivery-areas", deliveryAreaRoutes);
app.use('/api/permissions', permissionRoutes);
app.use('/api', rolePermissionRoutes);
app.use('/api/items', itemRoutes);
app.use('/api/product-import', bulkProductImportRoutes);
app.use('/api/item-prices', itemPriceRoutes);
app.use('/api/item-specifications', itemSpecificationRoutes);
app.use('/api/item-type-specifications', itemTypeSpecificationRoutes);
app.use('/api/item-specification-values', itemSpecificationValueRoutes);
app.use('/api/inventory-locations', inventoryLocationRoutes);
app.use('/api/inventory-stock', inventoryStockRoutes);
app.use('/api/inventory-stock-movements', inventoryStockMovementRoutes);
app.use('/api/goods-receipts', goodsReceiptRoutes);
app.use('/api/goods-receipt-items', goodsReceiptItemRoutes);
app.use('/api/purchase-orders', purchaseOrderRoutes);
app.use('/api/suppliers', supplierRoutes);
app.use('/api/purchase-order-items', purchaseOrderItemRoutes);
app.use('/api/brands', brandRoutes);
app.use('/api/units', unitRoutes);
app.use('/api/carts', cartRoutes);
app.use('/api/cart-items', cartItemRoutes);
app.use('/api/categories', categoryRoutes);
app.use('/api/deliveries', deliveryRoutes);
app.use('/api/orders', orderRoutes);
app.use('/api/delivery-status-history', deliveryStatusHistoryRoutes);
app.use('/api/invoices', invoiceRoutes);
app.use('/api/item-images', itemImageRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/notification-preferences', notificationPreferenceRoutes);
app.use('/api/oauth-accounts', oauthAccountRoutes);
app.use('/api/payments', paymentRoutes);

// Read-only gateway administration remains gated.
app.use('/api/gateway-admin',
    gatewayRouters.admin
);
app.use('/api/order-addresses', orderAddressRoutes);
app.use('/api/order-items', orderItemRoutes);
app.use('/api/order-promotions', orderPromotionRoutes);
app.use('/api/promotions', promotionRoutes);
app.use('/api/promotion-categories', promotionCategoryRoutes);
app.use('/api/promotion-items', promotionItemRoutes);
app.use('/api/product-reviews', productReviewRoutes);
app.use('/api/user-roles', userRoleRoutes);
app.use('/api', userSessionRoutes);
app.use('/api', wishlistRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/customer-addresses', customerAddressListRoutes);
app.use('/api/item-types', itemTypeRoutes);
app.use('/api/warranties', warrantyRoutes);
const warrantyClaims = require('./routes/warrantyClaimRoutes');
app.use('/api/my/warranty-claims', warrantyClaims.customer);
app.use('/api/admin/warranty-claims', warrantyClaims.admin);
app.use('/api/admin/combo-offers', require('./routes/comboOfferRoutes'));
// Verified independent combo checkout admission.
const {
    applicationComboAdmission
} = require('./services/comboCheckoutGate');

app.use('/api/store/combo-offers', applicationComboAdmission, require('./routes/publicComboOfferRoutes').publicComboOfferRoutes);
app.use("/api/customer-auth", customerAuthRoutes);
app.use('/api/customer-cart', applicationComboAdmission, customerCartRoutes);
app.use('/api/customer-checkout', applicationComboAdmission, customerCheckoutRoutes);

// PAYable application boundary. Activation remains blocked
// until provider verification and reconciliation are ready.
app.use('/api/gateway',
    gatewayRouters.customer
);

app.use('/api/guest-checkout', applicationComboAdmission, guestCheckoutRoutes);
app.use('/api/customer-orders', customerOrderRoutes);
app.use('/api/audit-logs', auditLogRoutes);
app.use('/api/item-payment-prices', itemPaymentPriceRoutes);

// Upload paths are generated with UUID filenames and replaced uploads get a
// new path, so browsers can safely reuse these immutable files between visits.
// Serve the prepared Meta feed without immutable caching.
app.use('/uploads/meta-catalog/products.csv', (req, res) => {
    res.set('Cache-Control', 'no-store');
    return res.status(410).json({
        error: 'Catalog feed URL retired'
    });
});

if (process.env.META_CATALOG_FEED_ENABLED === 'true') {
    app.use(
        '/api/feeds',
        require('./routes/metaCatalogStaticRoutes')
    );
}

app.use('/uploads', express.static(UPLOAD_ROOT, {
    maxAge: '1y',
    immutable: true,
    setHeaders(res) {
        // Public uploaded images use the same CORS response for every origin.
        // This prevents shared caches from reusing origin-specific CORS headers.
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.removeHeader('Access-Control-Allow-Credentials');
    },
}));
app.use('/api/item-videos', require('./routes/itemVideoRoutes'));

app.use('/api/customer/addresses', customerSelfAddressRoutes);
app.use('/api/my/notifications', myNotificationRoutes);
app.use('/api/my/notification-preferences', myNotificationPreferenceRoutes);
app.use('/api/store/landings', require('./routes/storeLandingRoutes'));
app.use('/api/store/categories', storeCategoryRoutes);
app.use('/api/store/products', storeProductRoutes);
app.use('/api/social-preview', socialPreviewRoutes);
app.use('/api/customer-wishlist', customerWishlistRoutes);
app.use('/api/homepage-banners', homepageBannerRoutes);
app.get('/api/store/banners', getPublicBanners);
app.use('/api/store/homepage-banners', publicHomepageBannerRoutes);
app.use('/api/store/homepage-sections', publicHomepageSectionRoutes);
app.use('/api/homepage-sections', homepageSectionRoutes);
app.use('/api/store/faqs', publicFaqRoutes);
app.use('/api/faqs', faqRoutes);
app.use('/api/store/contact-information', publicContactInformationRoutes);
app.use('/api/contact-information', contactInformationRoutes);
app.use('/api/merchant', require('./routes/merchantRoutes'));

// Meta Commerce Manager catalog feed.
if (process.env.META_CATALOG_FEED_ENABLED === 'true') {
    app.use('/api/feeds', require('./routes/metaCatalogRoutes'));
}

app.use('/api/stock-confirmation', stockConfirmationRoutes);
app.use('/api/discount-campaigns', discountCampaignRoutes);

app.get(
    '/api/store/campaign-countdown',
    require('./controllers/discountCampaignCountdownController')
        .getFeaturedCountdown
);
app.use('/api/campaign-frames', campaignFrameRoutes);
app.use('/api/store/website-theme', websiteThemeRoutes);
app.use('/api/website-themes', websiteThemeAdminRoutes);
app.use('/api/store/brands', storeBrandRoutes);
app.use('/api/customer-reviews', customerProductReviewRoutes);
app.use(
    '/api/review-email',
    require('./routes/reviewEmailOptOutRoutes')
);

app.use('/api/reports', reportRoutes);

const PORT = process.env.PORT || 5001;



async function startServer() {
    try {
        if (stagingStartupRequired) {
            await verifyStagingDatabaseIdentity(sequelize);

            const modelSequelize = require('./models').sequelize;

            await verifyStagingDatabaseIdentity(modelSequelize);

            console.log(
                '[STAGING] Both database identities verified'
            );
        }

        await sequelize.authenticate();

        // Preserve startup synchronization unless explicitly disabled.
        if (
            process.env.NODE_ENV !== 'production' ||
            stagingStartupRequired ||
            process.env.WEBSITE_THEME_SYNC_ON_STARTUP !== 'false'
        ) {
            const themeSync = await syncWebsiteThemes();

            console.log(
                `[Website Themes] Created: ${themeSync.created}, ` +
                `Updated: ${themeSync.updated}, ` +
                `Unchanged: ${themeSync.unchanged}, ` +
                `Disabled: ${themeSync.disabled}`
            );
        } else {
            console.log('[Website Themes] Startup sync disabled');
        }


        console.log("✅ MySQL database connected successfully");

        const suppressSandboxEmails =
            sandboxEmailsDisabled();

        const reviewWorker = suppressSandboxEmails
            ? null
            : require('../scripts/review-email');

        if (!suppressSandboxEmails) {
            if (process.env.WARRANTY_MAIL_WORKER !== 'cron') {
                require('../scripts/warranty-mail').startWorker();
            }

            reviewWorker.startWorker();
        } else {
            console.log('Sandbox email workers disabled');
        }

        const localHost = process.env.APP_ENV === 'development' &&
            process.env.NODE_ENV === 'development' ? '127.0.0.1' : undefined;
        const listenAddress = localHost ? { port: Number(PORT), host: localHost } : PORT;
        const server = app.listen(listenAddress, () => {
            console.log(`🚀 South West Backend running on port ${PORT}`);
        });

        let shuttingDown = false;

        async function shutdown() {
            if (shuttingDown) return;
            shuttingDown = true;

            const timeout = setTimeout(() => {
                console.error('[SHUTDOWN] Grace period exceeded');
                process.exit(1);
            }, 180000);

            timeout.unref();

            try {
                const serverClosed = new Promise((resolve, reject) => {
                    server.close(error => {
                        if (error) reject(error);
                        else resolve();
                    });
                });

                await Promise.all([
                    reviewWorker ? reviewWorker.stopWorker() : Promise.resolve(),
                    serverClosed
                ]);

                clearTimeout(timeout);
                process.exit(0);
            } catch {
                clearTimeout(timeout);
                console.error('[SHUTDOWN] Graceful shutdown failed');
                process.exit(1);
            }
        }

        process.once('SIGTERM', shutdown);
        process.once('SIGINT', shutdown);
    } catch (error) {
        console.error("❌ Unable to connect to MySQL:");
        if (stagingStartupRequired) {
            console.error('[STAGING] Startup rejected');
            process.exit(1);
        }

        console.error(error.message);
        if (process.env.NODE_ENV === 'production') {
            try {
                await sequelize.close();
            } catch {
                console.error('[DATABASE] Cleanup failed');
            }
            process.exit(1);
        }

    }
}

startServer();
