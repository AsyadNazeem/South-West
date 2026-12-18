'use strict';

module.exports = Object.entries({
    view: 'View Combo Offers',
    create: 'Create or duplicate Combo Offers',
    update: 'Edit Combo Offers and their images',
    publish: 'Manage Combo Offer publication status',
    archive: 'Archive Combo Offers',
    allocate_stock: 'Request dedicated Combo Offer stock changes'
}).map(([action, description]) => ({
    name: `combo_offers.${action}`, module: 'combo_offers', description
}));
