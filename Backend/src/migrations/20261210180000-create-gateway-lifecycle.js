'use strict';

// Each CREATE includes its indexes and constraints. MySQL commits DDL per table.
const scope = "provider VARCHAR(32) NOT NULL, environment ENUM('sandbox','live') NOT NULL";
const timestamps = 'created_at DATETIME(3) NOT NULL, updated_at DATETIME(3) NOT NULL';
const options = 'ENGINE=InnoDB DEFAULT CHARACTER SET ascii COLLATE ascii_bin';
const tables = {
    gateway_payment_attempts: `
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        payment_id BIGINT UNSIGNED NOT NULL,
        order_id BIGINT UNSIGNED NOT NULL,
        ${scope},
        merchant_invoice_ref VARCHAR(100) NOT NULL UNIQUE,
        provider_order_id VARCHAR(150),
        provider_transaction_id VARCHAR(150),
        expected_amount DECIMAL(15,2) NOT NULL CHECK (expected_amount > 0),
        currency CHAR(3) NOT NULL,
        status ENUM('created','session_requested','awaiting_payment','confirmed','failed','cancelled','expired','unknown') NOT NULL,
        session_expires_at DATETIME(3),
        last_reconciled_at DATETIME(3),
        error_code VARCHAR(32),
        ${timestamps},
        blocking_payment_id BIGINT UNSIGNED GENERATED ALWAYS AS
            (CASE WHEN status IN ('failed','cancelled','expired') THEN NULL ELSE payment_id END) STORED,
        UNIQUE KEY uq_gateway_blocking_payment (environment, blocking_payment_id),
        UNIQUE KEY uq_gateway_order_ref (provider,environment,provider_order_id),
        UNIQUE KEY uq_gateway_transaction (provider,environment,provider_transaction_id),
        UNIQUE KEY uq_gateway_attempt_scope (id,provider,environment),
        KEY ix_gateway_reconcile (environment,status,last_reconciled_at),
        FOREIGN KEY (payment_id) REFERENCES payments(id) ON DELETE RESTRICT,
        FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE RESTRICT`,
    gateway_refunds: `
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        attempt_id BIGINT UNSIGNED NOT NULL,
        ${scope},
        refund_ref VARCHAR(100) NOT NULL UNIQUE,
        amount DECIMAL(15,2) NOT NULL CHECK (amount > 0),
        status ENUM('pending','unknown','completed','failed','cancelled') NOT NULL,
        provider_refund_transaction_id VARCHAR(150),
        ${timestamps},
        UNIQUE KEY uq_gateway_refund_tx (provider,environment,provider_refund_transaction_id),
        UNIQUE KEY uq_gateway_refund_attempt (id,attempt_id),
        KEY ix_gateway_refund_balance (attempt_id,status),
        FOREIGN KEY (attempt_id,provider,environment)
            REFERENCES gateway_payment_attempts(id,provider,environment) ON DELETE RESTRICT`,
    gateway_webhook_events: `
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        ${scope},
        event_kind ENUM('payment','refund') NOT NULL,
        event_digest CHAR(64) NOT NULL,
        attempt_id BIGINT UNSIGNED,
        refund_id BIGINT UNSIGNED,
        status ENUM('needs_reconciliation','reviewed') NOT NULL,
        ${timestamps},
        UNIQUE KEY uq_gateway_event (provider,environment,event_kind,event_digest),
        KEY ix_gateway_event_queue (environment,status,created_at),
        CHECK (refund_id IS NULL OR (event_kind='refund' AND attempt_id IS NOT NULL)),
        FOREIGN KEY (attempt_id,provider,environment)
            REFERENCES gateway_payment_attempts(id,provider,environment) ON DELETE RESTRICT,
        FOREIGN KEY (refund_id,attempt_id) REFERENCES gateway_refunds(id,attempt_id) ON DELETE RESTRICT`
};

module.exports = {
    async up(q) {
        for (const [name, columns] of Object.entries(tables)) {
            await q.sequelize.query('CREATE TABLE IF NOT EXISTS ' + name + ' (' + columns + ') ' + options);
        }
    },
    async down(q) {
        for (const name of Object.keys(tables).reverse()) {
            await q.sequelize.query('DROP TABLE IF EXISTS ' + name);
        }
    }
};
