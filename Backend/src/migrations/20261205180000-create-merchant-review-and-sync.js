'use strict';
module.exports={
    async up(q) {
        // Each DDL statement commits independently on MySQL and MariaDB.
        await q.sequelize.query(`CREATE TABLE IF NOT EXISTS merchant_variant_reviews (
            variant_id BIGINT UNSIGNED PRIMARY KEY,
            gtin VARCHAR(14) CHARACTER SET ascii NULL,
            gtin_key CHAR(14) GENERATED ALWAYS AS (LPAD(gtin,14,'0')) STORED UNIQUE,
            mpn VARCHAR(70) NULL, evidence VARCHAR(500) NOT NULL,
            dimensions_json TEXT NULL, reviewed_by BIGINT UNSIGNED NOT NULL, reviewed_at DATETIME NOT NULL,
            FOREIGN KEY (variant_id) REFERENCES item_variants(id) ON DELETE CASCADE
        ) ENGINE=InnoDB`);
        await q.sequelize.query(`CREATE TABLE IF NOT EXISTS merchant_offer_sync (
            offer_id VARCHAR(100) PRIMARY KEY, payload_hash CHAR(64) NULL, submitted_at DATETIME NULL,
            result VARCHAR(32) NOT NULL, issue_codes TEXT NULL
        ) ENGINE=InnoDB`);
        await q.sequelize.query(`CREATE TABLE IF NOT EXISTS merchant_sync_runs (
            id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, started_at DATETIME NOT NULL, finished_at DATETIME NULL,
            outcome VARCHAR(24) NOT NULL, summary TEXT NULL
        ) ENGINE=InnoDB`);
    },
    async down(q) {
        for (const table of ['merchant_sync_runs','merchant_offer_sync','merchant_variant_reviews']) await q.dropTable(table);
    }
};
