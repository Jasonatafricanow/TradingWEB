-- Guarded idempotent migration: web PO draft/partial lifecycle + pack snapshot fields

SET @db = DATABASE();
--> statement-breakpoint

-- Drop legacy status CHECK constraint only if it still lacks 'draft'
SET @needs_drop_chk = (
	SELECT COUNT(*)
	FROM information_schema.TABLE_CONSTRAINTS tc
	JOIN information_schema.CHECK_CONSTRAINTS cc
		ON cc.CONSTRAINT_SCHEMA = tc.CONSTRAINT_SCHEMA AND cc.CONSTRAINT_NAME = tc.CONSTRAINT_NAME
	WHERE tc.CONSTRAINT_SCHEMA = @db
		AND tc.TABLE_NAME = 'pos_purchase_orders'
		AND tc.CONSTRAINT_NAME = 'pos_purchase_orders_status_check'
		AND cc.CHECK_CLAUSE NOT LIKE '%draft%'
);
--> statement-breakpoint
SET @sql = IF(@needs_drop_chk > 0, 'ALTER TABLE `pos_purchase_orders` DROP CHECK `pos_purchase_orders_status_check`', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

-- Allow store_id to be NULL when destination is a warehouse without a linked store
SET @needs_null_store = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_orders' AND COLUMN_NAME = 'store_id' AND IS_NULLABLE = 'NO');
--> statement-breakpoint
SET @store_coll = IFNULL((SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_orders' AND COLUMN_NAME = 'store_id'), @@collation_database);
--> statement-breakpoint
SET @sql = IF(@needs_null_store > 0, CONCAT('ALTER TABLE `pos_purchase_orders` MODIFY COLUMN `store_id` varchar(36) CHARACTER SET utf8mb4 COLLATE ', @store_coll, ' NULL'), 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @exists = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_orders' AND COLUMN_NAME = 'expected_arrival_at');
--> statement-breakpoint
SET @sql = IF(@exists = 0, 'ALTER TABLE `pos_purchase_orders` ADD COLUMN `expected_arrival_at` timestamp NULL', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @exists = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_orders' AND COLUMN_NAME = 'payment_terms');
--> statement-breakpoint
SET @sql = IF(@exists = 0, 'ALTER TABLE `pos_purchase_orders` ADD COLUMN `payment_terms` varchar(120) NULL', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @exists = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_orders' AND COLUMN_NAME = 'currency');
--> statement-breakpoint
SET @sql = IF(@exists = 0, 'ALTER TABLE `pos_purchase_orders` ADD COLUMN `currency` varchar(8) NOT NULL DEFAULT ''MZN''', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @exists = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_orders' AND COLUMN_NAME = 'notes');
--> statement-breakpoint
SET @sql = IF(@exists = 0, 'ALTER TABLE `pos_purchase_orders` ADD COLUMN `notes` text NULL', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @exists = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_orders' AND COLUMN_NAME = 'confirmed_at');
--> statement-breakpoint
SET @sql = IF(@exists = 0, 'ALTER TABLE `pos_purchase_orders` ADD COLUMN `confirmed_at` timestamp NULL', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @staff_id_coll = IFNULL((SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'staff' AND COLUMN_NAME = 'id'), @@collation_database);
--> statement-breakpoint
SET @exists = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_orders' AND COLUMN_NAME = 'confirmed_by');
--> statement-breakpoint
SET @sql = IF(@exists = 0, CONCAT('ALTER TABLE `pos_purchase_orders` ADD COLUMN `confirmed_by` varchar(36) CHARACTER SET utf8mb4 COLLATE ', @staff_id_coll, ' NULL'), 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @exists = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_orders' AND COLUMN_NAME = 'cancelled_at');
--> statement-breakpoint
SET @sql = IF(@exists = 0, 'ALTER TABLE `pos_purchase_orders` ADD COLUMN `cancelled_at` timestamp NULL', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @exists = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_orders' AND COLUMN_NAME = 'updated_at');
--> statement-breakpoint
SET @sql = IF(@exists = 0, 'ALTER TABLE `pos_purchase_orders` ADD COLUMN `updated_at` timestamp NULL', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @fk_exists = (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_orders' AND CONSTRAINT_NAME = 'pos_purchase_orders_confirmed_by_fk' AND CONSTRAINT_TYPE = 'FOREIGN KEY');
--> statement-breakpoint
SET @col_coll = (SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_orders' AND COLUMN_NAME = 'confirmed_by');
--> statement-breakpoint
SET @sql = IF(@fk_exists = 0 AND IFNULL(@col_coll, '') <> @staff_id_coll, CONCAT('ALTER TABLE `pos_purchase_orders` MODIFY COLUMN `confirmed_by` varchar(36) CHARACTER SET utf8mb4 COLLATE ', @staff_id_coll, ' NULL'), 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint
SET @sql = IF(@fk_exists = 0, 'ALTER TABLE `pos_purchase_orders` ADD CONSTRAINT `pos_purchase_orders_confirmed_by_fk` FOREIGN KEY (`confirmed_by`) REFERENCES `staff` (`id`)', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @chk_exists = (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_orders' AND CONSTRAINT_NAME = 'pos_purchase_orders_status_check' AND CONSTRAINT_TYPE = 'CHECK');
--> statement-breakpoint
SET @sql = IF(@chk_exists = 0, 'ALTER TABLE `pos_purchase_orders` ADD CONSTRAINT `pos_purchase_orders_status_check` CHECK (`status` IN (''draft'', ''ordered'', ''partially_received'', ''received'', ''cancelled''))', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @exists = (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_orders' AND INDEX_NAME = 'pos_purchase_orders_eta_idx');
--> statement-breakpoint
SET @sql = IF(@exists = 0, 'CREATE INDEX `pos_purchase_orders_eta_idx` ON `pos_purchase_orders` (`expected_arrival_at`)', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @sp_id_coll = IFNULL((SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'supplier_products' AND COLUMN_NAME = 'id'), @@collation_database);
--> statement-breakpoint
SET @exists = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_order_items' AND COLUMN_NAME = 'supplier_product_id');
--> statement-breakpoint
SET @sql = IF(@exists = 0, CONCAT('ALTER TABLE `pos_purchase_order_items` ADD COLUMN `supplier_product_id` varchar(36) CHARACTER SET utf8mb4 COLLATE ', @sp_id_coll, ' NULL'), 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @exists = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_order_items' AND COLUMN_NAME = 'supplier_sku');
--> statement-breakpoint
SET @sql = IF(@exists = 0, 'ALTER TABLE `pos_purchase_order_items` ADD COLUMN `supplier_sku` varchar(100) NULL', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @exists = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_order_items' AND COLUMN_NAME = 'purchase_unit');
--> statement-breakpoint
SET @sql = IF(@exists = 0, 'ALTER TABLE `pos_purchase_order_items` ADD COLUMN `purchase_unit` varchar(40) NOT NULL DEFAULT ''unit''', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @exists = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_order_items' AND COLUMN_NAME = 'pack_size');
--> statement-breakpoint
SET @sql = IF(@exists = 0, 'ALTER TABLE `pos_purchase_order_items` ADD COLUMN `pack_size` int NOT NULL DEFAULT 1', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @exists = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_order_items' AND COLUMN_NAME = 'purchase_qty');
--> statement-breakpoint
SET @sql = IF(@exists = 0, 'ALTER TABLE `pos_purchase_order_items` ADD COLUMN `purchase_qty` int NOT NULL DEFAULT 1', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @exists = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_order_items' AND COLUMN_NAME = 'pack_price');
--> statement-breakpoint
SET @sql = IF(@exists = 0, 'ALTER TABLE `pos_purchase_order_items` ADD COLUMN `pack_price` decimal(12,2) NULL', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @exists = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_order_items' AND COLUMN_NAME = 'currency');
--> statement-breakpoint
SET @sql = IF(@exists = 0, 'ALTER TABLE `pos_purchase_order_items` ADD COLUMN `currency` varchar(8) NOT NULL DEFAULT ''MZN''', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @exists = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_order_items' AND COLUMN_NAME = 'line_total');
--> statement-breakpoint
SET @sql = IF(@exists = 0, 'ALTER TABLE `pos_purchase_order_items` ADD COLUMN `line_total` decimal(14,2) NULL', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
