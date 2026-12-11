'use strict';

const tables = {
    gateway_payment_outbox: `
        payment_id BIGINT UNSIGNED PRIMARY KEY,
        invoice_id BIGINT UNSIGNED NOT NULL UNIQUE,
        status ENUM('pending','processing','sent','failed') NOT NULL DEFAULT 'pending',
        available_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        claim_token CHAR(36), sent_at DATETIME(3),
        attempts INT UNSIGNED NOT NULL DEFAULT 0,
        INDEX ix_gateway_outbox_ready (status, available_at),
        FOREIGN KEY (payment_id) REFERENCES payments(id) ON DELETE RESTRICT,
        FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON DELETE RESTRICT`,
    gateway_invoice_refund_adjustments: `
        refund_id BIGINT UNSIGNED PRIMARY KEY,
        invoice_id BIGINT UNSIGNED NOT NULL,
        amount DECIMAL(15,2) NOT NULL CHECK (amount > 0),
        created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        FOREIGN KEY (refund_id) REFERENCES gateway_refunds(id) ON DELETE RESTRICT,
        FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON DELETE RESTRICT`
};

module.exports = {
    async up(q) {
        for (const [name, columns] of Object.entries(tables)) {
            await q.sequelize.query('CREATE TABLE IF NOT EXISTS ' + name + ' (' + columns + ') ENGINE=InnoDB');
        }
    },
    async down(q) {
        // Run with writers stopped. MySQL DDL commits independently.
        for (const name of Object.keys(tables)) {
            const [rows] = await q.sequelize.query('SELECT 1 FROM ' + name + ' LIMIT 1');
            if (rows.length) throw new Error('Preserve gateway invoice history before rollback');
        }
        for (const name of Object.keys(tables).reverse()) await q.dropTable(name);
    }
};
