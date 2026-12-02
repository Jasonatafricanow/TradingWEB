-- Migration: 0042 - Suppliers directory and idempotent legacy warehouse mapping

CREATE TABLE IF NOT EXISTS `suppliers` (
  `id` varchar(36) NOT NULL DEFAULT (UUID()) PRIMARY KEY,
  `code` varchar(64) NOT NULL,
  `name` varchar(200) NOT NULL,
  `contact_name` varchar(120) NULL,
  `contact_phone` varchar(64) NULL,
  `contact_email` varchar(255) NULL,
  `address` varchar(500) NULL,
  `notes` text NULL,
  `is_active` boolean NOT NULL DEFAULT true,
  `source_warehouse_id` varchar(36) NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NULL,
  UNIQUE KEY `suppliers_code_unique` (`code`),
  UNIQUE KEY `suppliers_source_warehouse_unique` (`source_warehouse_id`),
  INDEX `suppliers_name_idx` (`name`),
  INDEX `suppliers_active_idx` (`is_active`)
) ENGINE=InnoDB;
--> statement-breakpoint

SET @db = DATABASE();
--> statement-breakpoint

SET @wh_id_coll = IFNULL(
  (SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'warehouses' AND COLUMN_NAME = 'id'),
  @@collation_database
);
--> statement-breakpoint
SET @src_wh_coll = (SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'suppliers' AND COLUMN_NAME = 'source_warehouse_id');
--> statement-breakpoint
SET @sql = IF(
  IFNULL(@src_wh_coll, '') <> @wh_id_coll,
  CONCAT('ALTER TABLE `suppliers` MODIFY COLUMN `source_warehouse_id` varchar(36) CHARACTER SET utf8mb4 COLLATE ', @wh_id_coll, ' NULL'),
  'SELECT "skip" AS s'
);
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @sup_id_coll = IFNULL(
  (SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'suppliers' AND COLUMN_NAME = 'id'),
  @@collation_database
);
--> statement-breakpoint

SET @exists = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_orders' AND COLUMN_NAME = 'supplier_id');
--> statement-breakpoint
SET @sql = IF(
  @exists = 0,
  CONCAT('ALTER TABLE pos_purchase_orders ADD COLUMN supplier_id VARCHAR(36) CHARACTER SET utf8mb4 COLLATE ', @sup_id_coll, ' NULL AFTER supplier'),
  'SELECT "skip" AS s'
);
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @exists = (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_orders' AND INDEX_NAME = 'pos_purchase_orders_supplier_idx');
--> statement-breakpoint
SET @sql = IF(@exists = 0, 'ALTER TABLE pos_purchase_orders ADD INDEX pos_purchase_orders_supplier_idx (supplier_id)', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @fk_exists = (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_orders' AND CONSTRAINT_NAME = 'pos_purchase_orders_supplier_fk' AND CONSTRAINT_TYPE = 'FOREIGN KEY');
--> statement-breakpoint
SET @po_sup_coll = (SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_orders' AND COLUMN_NAME = 'supplier_id');
--> statement-breakpoint
SET @sql = IF(
  @fk_exists = 0 AND IFNULL(@po_sup_coll, '') <> @sup_id_coll,
  CONCAT('ALTER TABLE pos_purchase_orders MODIFY COLUMN supplier_id VARCHAR(36) CHARACTER SET utf8mb4 COLLATE ', @sup_id_coll, ' NULL'),
  'SELECT "skip" AS s'
);
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @sql = IF(@fk_exists = 0, 'ALTER TABLE pos_purchase_orders ADD CONSTRAINT pos_purchase_orders_supplier_fk FOREIGN KEY (supplier_id) REFERENCES suppliers(id)', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

-- Idempotently backfill legacy warehouses with type='supplier'.
-- Each legacy warehouse keeps its distinct row keyed by source_warehouse_id;
-- duplicate names are never silently merged.
INSERT INTO suppliers (id, code, name, address, is_active, source_warehouse_id, created_at)
SELECT
  UUID(),
  CONCAT('SUP-WH-', UPPER(LEFT(REPLACE(w.id, '-', ''), 12))),
  w.name,
  w.location,
  w.is_active,
  w.id,
  w.created_at
FROM warehouses w
WHERE w.type = 'supplier'
  AND NOT EXISTS (
    SELECT 1 FROM suppliers s WHERE s.source_warehouse_id = w.id
  );
