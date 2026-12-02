SET @db = DATABASE();
--> statement-breakpoint

SET @exists = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_order_items' AND COLUMN_NAME = 'rejected_qty');
--> statement-breakpoint
SET @sql = IF(@exists = 0, 'ALTER TABLE `pos_purchase_order_items` ADD COLUMN `rejected_qty` int NOT NULL DEFAULT 0', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @chk = (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_order_items' AND CONSTRAINT_NAME = 'pos_purchase_order_items_rejected_qty_check' AND CONSTRAINT_TYPE = 'CHECK');
--> statement-breakpoint
SET @sql = IF(@chk = 0, 'ALTER TABLE `pos_purchase_order_items` ADD CONSTRAINT `pos_purchase_order_items_rejected_qty_check` CHECK (`rejected_qty` >= 0)', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @chk = (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_order_items' AND CONSTRAINT_NAME = 'pos_purchase_order_items_total_qty_check' AND CONSTRAINT_TYPE = 'CHECK');
--> statement-breakpoint
SET @sql = IF(@chk = 0, 'ALTER TABLE `pos_purchase_order_items` ADD CONSTRAINT `pos_purchase_order_items_total_qty_check` CHECK (`received_qty` + `rejected_qty` <= `ordered_qty`)', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS `pos_purchase_receipts` (
	`id` varchar(36) NOT NULL DEFAULT (uuid()),
	`purchase_order_id` varchar(36) NOT NULL,
	`receipt_number` varchar(64) NOT NULL,
	`warehouse_id` varchar(36) DEFAULT NULL,
	`store_id` varchar(36) DEFAULT NULL,
	`status` varchar(20) NOT NULL DEFAULT 'completed',
	`idempotency_key` varchar(160) NOT NULL,
	`received_by` varchar(36) NOT NULL,
	`approved_by` varchar(36) DEFAULT NULL,
	`notes` text,
	`received_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
	`created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (`id`),
	UNIQUE KEY `pos_po_receipts_number_unique` (`receipt_number`),
	UNIQUE KEY `pos_po_receipts_idempotency_unique` (`idempotency_key`),
	KEY `pos_po_receipts_po_idx` (`purchase_order_id`,`received_at`)
);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS `pos_purchase_receipt_items` (
	`id` varchar(36) NOT NULL DEFAULT (uuid()),
	`receipt_id` varchar(36) NOT NULL,
	`purchase_order_item_id` varchar(36) NOT NULL,
	`product_id` varchar(36) NOT NULL,
	`variant_id` varchar(36) DEFAULT NULL,
	`accepted_qty` int NOT NULL DEFAULT '0',
	`rejected_qty` int NOT NULL DEFAULT '0',
	`rejection_reason` varchar(200) DEFAULT NULL,
	`lot_number` varchar(100) DEFAULT NULL,
	`unit_cost` decimal(12,2) NOT NULL,
	`inventory_transaction_id` varchar(36) DEFAULT NULL,
	PRIMARY KEY (`id`),
	KEY `pos_po_receipt_items_receipt_idx` (`receipt_id`),
	KEY `pos_po_receipt_items_po_item_idx` (`purchase_order_item_id`),
	CONSTRAINT `pos_po_receipt_items_accepted_check` CHECK (`accepted_qty` >= 0),
	CONSTRAINT `pos_po_receipt_items_rejected_check` CHECK (`rejected_qty` >= 0)
);
--> statement-breakpoint

SET @po_id_coll = IFNULL((SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_orders' AND COLUMN_NAME = 'id'), @@collation_database);
--> statement-breakpoint
SET @wh_id_coll = IFNULL((SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'warehouses' AND COLUMN_NAME = 'id'), @@collation_database);
--> statement-breakpoint
SET @store_id_coll = IFNULL((SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'stores' AND COLUMN_NAME = 'id'), @@collation_database);
--> statement-breakpoint
SET @staff_id_coll = IFNULL((SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'staff' AND COLUMN_NAME = 'id'), @@collation_database);
--> statement-breakpoint
SET @rec_id_coll = IFNULL((SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_receipts' AND COLUMN_NAME = 'id'), @@collation_database);
--> statement-breakpoint
SET @po_item_id_coll = IFNULL((SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_order_items' AND COLUMN_NAME = 'id'), @@collation_database);
--> statement-breakpoint
SET @prod_id_coll = IFNULL((SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'products' AND COLUMN_NAME = 'id'), @@collation_database);
--> statement-breakpoint
SET @var_id_coll = IFNULL((SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'product_variants' AND COLUMN_NAME = 'id'), @@collation_database);
--> statement-breakpoint
SET @inv_tx_id_coll = IFNULL((SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'inventory_transactions' AND COLUMN_NAME = 'id'), @@collation_database);
--> statement-breakpoint

SET @fk_exists = (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_receipts' AND CONSTRAINT_NAME = 'pos_po_receipts_po_fk' AND CONSTRAINT_TYPE = 'FOREIGN KEY');
--> statement-breakpoint
SET @col_coll = (SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_receipts' AND COLUMN_NAME = 'purchase_order_id');
--> statement-breakpoint
SET @sql = IF(@fk_exists = 0 AND IFNULL(@col_coll, '') <> @po_id_coll, CONCAT('ALTER TABLE `pos_purchase_receipts` MODIFY COLUMN `purchase_order_id` varchar(36) CHARACTER SET utf8mb4 COLLATE ', @po_id_coll, ' NOT NULL'), 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint
SET @sql = IF(@fk_exists = 0, 'ALTER TABLE `pos_purchase_receipts` ADD CONSTRAINT `pos_po_receipts_po_fk` FOREIGN KEY (`purchase_order_id`) REFERENCES `pos_purchase_orders` (`id`) ON DELETE CASCADE', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @fk_exists = (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_receipts' AND CONSTRAINT_NAME = 'pos_po_receipts_warehouse_fk' AND CONSTRAINT_TYPE = 'FOREIGN KEY');
--> statement-breakpoint
SET @col_coll = (SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_receipts' AND COLUMN_NAME = 'warehouse_id');
--> statement-breakpoint
SET @sql = IF(@fk_exists = 0 AND IFNULL(@col_coll, '') <> @wh_id_coll, CONCAT('ALTER TABLE `pos_purchase_receipts` MODIFY COLUMN `warehouse_id` varchar(36) CHARACTER SET utf8mb4 COLLATE ', @wh_id_coll, ' DEFAULT NULL'), 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint
SET @sql = IF(@fk_exists = 0, 'ALTER TABLE `pos_purchase_receipts` ADD CONSTRAINT `pos_po_receipts_warehouse_fk` FOREIGN KEY (`warehouse_id`) REFERENCES `warehouses` (`id`)', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @fk_exists = (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_receipts' AND CONSTRAINT_NAME = 'pos_po_receipts_store_fk' AND CONSTRAINT_TYPE = 'FOREIGN KEY');
--> statement-breakpoint
SET @col_coll = (SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_receipts' AND COLUMN_NAME = 'store_id');
--> statement-breakpoint
SET @sql = IF(@fk_exists = 0 AND IFNULL(@col_coll, '') <> @store_id_coll, CONCAT('ALTER TABLE `pos_purchase_receipts` MODIFY COLUMN `store_id` varchar(36) CHARACTER SET utf8mb4 COLLATE ', @store_id_coll, ' DEFAULT NULL'), 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint
SET @sql = IF(@fk_exists = 0, 'ALTER TABLE `pos_purchase_receipts` ADD CONSTRAINT `pos_po_receipts_store_fk` FOREIGN KEY (`store_id`) REFERENCES `stores` (`id`)', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @fk_exists = (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_receipts' AND CONSTRAINT_NAME = 'pos_po_receipts_received_by_fk' AND CONSTRAINT_TYPE = 'FOREIGN KEY');
--> statement-breakpoint
SET @col_coll = (SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_receipts' AND COLUMN_NAME = 'received_by');
--> statement-breakpoint
SET @sql = IF(@fk_exists = 0 AND IFNULL(@col_coll, '') <> @staff_id_coll, CONCAT('ALTER TABLE `pos_purchase_receipts` MODIFY COLUMN `received_by` varchar(36) CHARACTER SET utf8mb4 COLLATE ', @staff_id_coll, ' NOT NULL'), 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint
SET @sql = IF(@fk_exists = 0, 'ALTER TABLE `pos_purchase_receipts` ADD CONSTRAINT `pos_po_receipts_received_by_fk` FOREIGN KEY (`received_by`) REFERENCES `staff` (`id`)', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @fk_exists = (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_receipts' AND CONSTRAINT_NAME = 'pos_po_receipts_approved_by_fk' AND CONSTRAINT_TYPE = 'FOREIGN KEY');
--> statement-breakpoint
SET @col_coll = (SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_receipts' AND COLUMN_NAME = 'approved_by');
--> statement-breakpoint
SET @sql = IF(@fk_exists = 0 AND IFNULL(@col_coll, '') <> @staff_id_coll, CONCAT('ALTER TABLE `pos_purchase_receipts` MODIFY COLUMN `approved_by` varchar(36) CHARACTER SET utf8mb4 COLLATE ', @staff_id_coll, ' DEFAULT NULL'), 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint
SET @sql = IF(@fk_exists = 0, 'ALTER TABLE `pos_purchase_receipts` ADD CONSTRAINT `pos_po_receipts_approved_by_fk` FOREIGN KEY (`approved_by`) REFERENCES `staff` (`id`)', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @fk_exists = (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_receipt_items' AND CONSTRAINT_NAME = 'pos_po_receipt_items_receipt_fk' AND CONSTRAINT_TYPE = 'FOREIGN KEY');
--> statement-breakpoint
SET @col_coll = (SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_receipt_items' AND COLUMN_NAME = 'receipt_id');
--> statement-breakpoint
SET @sql = IF(@fk_exists = 0 AND IFNULL(@col_coll, '') <> @rec_id_coll, CONCAT('ALTER TABLE `pos_purchase_receipt_items` MODIFY COLUMN `receipt_id` varchar(36) CHARACTER SET utf8mb4 COLLATE ', @rec_id_coll, ' NOT NULL'), 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint
SET @sql = IF(@fk_exists = 0, 'ALTER TABLE `pos_purchase_receipt_items` ADD CONSTRAINT `pos_po_receipt_items_receipt_fk` FOREIGN KEY (`receipt_id`) REFERENCES `pos_purchase_receipts` (`id`) ON DELETE CASCADE', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @fk_exists = (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_receipt_items' AND CONSTRAINT_NAME = 'pos_po_receipt_items_po_item_fk' AND CONSTRAINT_TYPE = 'FOREIGN KEY');
--> statement-breakpoint
SET @col_coll = (SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_receipt_items' AND COLUMN_NAME = 'purchase_order_item_id');
--> statement-breakpoint
SET @sql = IF(@fk_exists = 0 AND IFNULL(@col_coll, '') <> @po_item_id_coll, CONCAT('ALTER TABLE `pos_purchase_receipt_items` MODIFY COLUMN `purchase_order_item_id` varchar(36) CHARACTER SET utf8mb4 COLLATE ', @po_item_id_coll, ' NOT NULL'), 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint
SET @sql = IF(@fk_exists = 0, 'ALTER TABLE `pos_purchase_receipt_items` ADD CONSTRAINT `pos_po_receipt_items_po_item_fk` FOREIGN KEY (`purchase_order_item_id`) REFERENCES `pos_purchase_order_items` (`id`) ON DELETE CASCADE', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @fk_exists = (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_receipt_items' AND CONSTRAINT_NAME = 'pos_po_receipt_items_product_fk' AND CONSTRAINT_TYPE = 'FOREIGN KEY');
--> statement-breakpoint
SET @col_coll = (SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_receipt_items' AND COLUMN_NAME = 'product_id');
--> statement-breakpoint
SET @sql = IF(@fk_exists = 0 AND IFNULL(@col_coll, '') <> @prod_id_coll, CONCAT('ALTER TABLE `pos_purchase_receipt_items` MODIFY COLUMN `product_id` varchar(36) CHARACTER SET utf8mb4 COLLATE ', @prod_id_coll, ' NOT NULL'), 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint
SET @sql = IF(@fk_exists = 0, 'ALTER TABLE `pos_purchase_receipt_items` ADD CONSTRAINT `pos_po_receipt_items_product_fk` FOREIGN KEY (`product_id`) REFERENCES `products` (`id`)', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @fk_exists = (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_receipt_items' AND CONSTRAINT_NAME = 'pos_po_receipt_items_variant_fk' AND CONSTRAINT_TYPE = 'FOREIGN KEY');
--> statement-breakpoint
SET @col_coll = (SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_receipt_items' AND COLUMN_NAME = 'variant_id');
--> statement-breakpoint
SET @sql = IF(@fk_exists = 0 AND IFNULL(@col_coll, '') <> @var_id_coll, CONCAT('ALTER TABLE `pos_purchase_receipt_items` MODIFY COLUMN `variant_id` varchar(36) CHARACTER SET utf8mb4 COLLATE ', @var_id_coll, ' DEFAULT NULL'), 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint
SET @sql = IF(@fk_exists = 0, 'ALTER TABLE `pos_purchase_receipt_items` ADD CONSTRAINT `pos_po_receipt_items_variant_fk` FOREIGN KEY (`variant_id`) REFERENCES `product_variants` (`id`)', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @col_coll = (SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_receipt_items' AND COLUMN_NAME = 'inventory_transaction_id');
--> statement-breakpoint
SET @sql = IF(IFNULL(@col_coll, '') <> @inv_tx_id_coll, CONCAT('ALTER TABLE `pos_purchase_receipt_items` MODIFY COLUMN `inventory_transaction_id` varchar(36) CHARACTER SET utf8mb4 COLLATE ', @inv_tx_id_coll, ' DEFAULT NULL'), 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
