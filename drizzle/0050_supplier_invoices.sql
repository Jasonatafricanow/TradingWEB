CREATE TABLE IF NOT EXISTS `supplier_invoices` (
	`id` varchar(36) NOT NULL DEFAULT (uuid()),
	`supplier_id` varchar(36) NOT NULL,
	`purchase_order_id` varchar(36) NOT NULL,
	`invoice_number` varchar(80) NOT NULL,
	`currency` varchar(8) NOT NULL DEFAULT 'MZN',
	`invoice_date` timestamp NULL DEFAULT NULL,
	`billed_total` decimal(14,2) NOT NULL DEFAULT '0.00',
	`accepted_value` decimal(14,2) NOT NULL DEFAULT '0.00',
	`variance_amount` decimal(14,2) NOT NULL DEFAULT '0.00',
	`status` varchar(30) NOT NULL DEFAULT 'pending_review',
	`notes` text DEFAULT NULL,
	`resolution_note` text DEFAULT NULL,
	`resolved_by` varchar(36) DEFAULT NULL,
	`resolved_at` timestamp NULL DEFAULT NULL,
	`idempotency_key` varchar(120) DEFAULT NULL,
	`created_by` varchar(36) DEFAULT NULL,
	`created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
	`updated_at` timestamp NULL DEFAULT NULL,
	PRIMARY KEY (`id`),
	UNIQUE KEY `supplier_invoices_supplier_number_unique` (`supplier_id`,`invoice_number`),
	UNIQUE KEY `supplier_invoices_idem_unique` (`idempotency_key`),
	KEY `supplier_invoices_po_status_idx` (`purchase_order_id`,`status`)
);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS `supplier_invoice_items` (
	`id` varchar(36) NOT NULL DEFAULT (uuid()),
	`invoice_id` varchar(36) NOT NULL,
	`purchase_order_item_id` varchar(36) NOT NULL,
	`receipt_id` varchar(36) DEFAULT NULL,
	`product_id` varchar(36) NOT NULL,
	`variant_id` varchar(36) DEFAULT NULL,
	`billed_qty` int NOT NULL,
	`billed_unit_price` decimal(12,2) NOT NULL,
	`billed_line_total` decimal(14,2) NOT NULL,
	`accepted_qty` int NOT NULL DEFAULT 0,
	`rejected_qty` int NOT NULL DEFAULT 0,
	`accepted_value` decimal(14,2) NOT NULL DEFAULT '0.00',
	`variance_amount` decimal(14,2) NOT NULL DEFAULT '0.00',
	`variance_reason` varchar(255) DEFAULT NULL,
	PRIMARY KEY (`id`),
	KEY `supplier_invoice_items_inv_idx` (`invoice_id`),
	KEY `supplier_invoice_items_po_item_idx` (`purchase_order_item_id`)
);
--> statement-breakpoint

SET @db = DATABASE();
--> statement-breakpoint

SET @sup_id_coll = IFNULL((SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'suppliers' AND COLUMN_NAME = 'id'), @@collation_database);
--> statement-breakpoint
SET @po_id_coll = IFNULL((SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_orders' AND COLUMN_NAME = 'id'), @@collation_database);
--> statement-breakpoint
SET @inv_id_coll = IFNULL((SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'supplier_invoices' AND COLUMN_NAME = 'id'), @@collation_database);
--> statement-breakpoint
SET @po_item_id_coll = IFNULL((SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_order_items' AND COLUMN_NAME = 'id'), @@collation_database);
--> statement-breakpoint
SET @prod_id_coll = IFNULL((SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'products' AND COLUMN_NAME = 'id'), @@collation_database);
--> statement-breakpoint
SET @var_id_coll = IFNULL((SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'product_variants' AND COLUMN_NAME = 'id'), @@collation_database);
--> statement-breakpoint
SET @rec_id_coll = IFNULL((SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_receipts' AND COLUMN_NAME = 'id'), @@collation_database);
--> statement-breakpoint
SET @staff_id_coll = IFNULL((SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'staff' AND COLUMN_NAME = 'id'), @@collation_database);
--> statement-breakpoint

SET @fk_exists = (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = @db AND TABLE_NAME = 'supplier_invoices' AND CONSTRAINT_NAME = 'supplier_invoices_supplier_fk' AND CONSTRAINT_TYPE = 'FOREIGN KEY');
--> statement-breakpoint
SET @col_coll = (SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'supplier_invoices' AND COLUMN_NAME = 'supplier_id');
--> statement-breakpoint
SET @sql = IF(@fk_exists = 0 AND IFNULL(@col_coll, '') <> @sup_id_coll, CONCAT('ALTER TABLE `supplier_invoices` MODIFY COLUMN `supplier_id` varchar(36) CHARACTER SET utf8mb4 COLLATE ', @sup_id_coll, ' NOT NULL'), 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint
SET @sql = IF(@fk_exists = 0, 'ALTER TABLE `supplier_invoices` ADD CONSTRAINT `supplier_invoices_supplier_fk` FOREIGN KEY (`supplier_id`) REFERENCES `suppliers` (`id`) ON DELETE RESTRICT', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @fk_exists = (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = @db AND TABLE_NAME = 'supplier_invoices' AND CONSTRAINT_NAME = 'supplier_invoices_po_fk' AND CONSTRAINT_TYPE = 'FOREIGN KEY');
--> statement-breakpoint
SET @col_coll = (SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'supplier_invoices' AND COLUMN_NAME = 'purchase_order_id');
--> statement-breakpoint
SET @sql = IF(@fk_exists = 0 AND IFNULL(@col_coll, '') <> @po_id_coll, CONCAT('ALTER TABLE `supplier_invoices` MODIFY COLUMN `purchase_order_id` varchar(36) CHARACTER SET utf8mb4 COLLATE ', @po_id_coll, ' NOT NULL'), 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint
SET @sql = IF(@fk_exists = 0, 'ALTER TABLE `supplier_invoices` ADD CONSTRAINT `supplier_invoices_po_fk` FOREIGN KEY (`purchase_order_id`) REFERENCES `pos_purchase_orders` (`id`) ON DELETE RESTRICT', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @col_coll = (SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'supplier_invoices' AND COLUMN_NAME = 'resolved_by');
--> statement-breakpoint
SET @sql = IF(IFNULL(@col_coll, '') <> @staff_id_coll, CONCAT('ALTER TABLE `supplier_invoices` MODIFY COLUMN `resolved_by` varchar(36) CHARACTER SET utf8mb4 COLLATE ', @staff_id_coll, ' DEFAULT NULL'), 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @col_coll = (SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'supplier_invoices' AND COLUMN_NAME = 'created_by');
--> statement-breakpoint
SET @sql = IF(IFNULL(@col_coll, '') <> @staff_id_coll, CONCAT('ALTER TABLE `supplier_invoices` MODIFY COLUMN `created_by` varchar(36) CHARACTER SET utf8mb4 COLLATE ', @staff_id_coll, ' DEFAULT NULL'), 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @fk_exists = (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = @db AND TABLE_NAME = 'supplier_invoice_items' AND CONSTRAINT_NAME = 'supplier_invoice_items_inv_fk' AND CONSTRAINT_TYPE = 'FOREIGN KEY');
--> statement-breakpoint
SET @col_coll = (SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'supplier_invoice_items' AND COLUMN_NAME = 'invoice_id');
--> statement-breakpoint
SET @sql = IF(@fk_exists = 0 AND IFNULL(@col_coll, '') <> @inv_id_coll, CONCAT('ALTER TABLE `supplier_invoice_items` MODIFY COLUMN `invoice_id` varchar(36) CHARACTER SET utf8mb4 COLLATE ', @inv_id_coll, ' NOT NULL'), 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint
SET @sql = IF(@fk_exists = 0, 'ALTER TABLE `supplier_invoice_items` ADD CONSTRAINT `supplier_invoice_items_inv_fk` FOREIGN KEY (`invoice_id`) REFERENCES `supplier_invoices` (`id`) ON DELETE CASCADE', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @fk_exists = (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = @db AND TABLE_NAME = 'supplier_invoice_items' AND CONSTRAINT_NAME = 'supplier_invoice_items_po_item_fk' AND CONSTRAINT_TYPE = 'FOREIGN KEY');
--> statement-breakpoint
SET @col_coll = (SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'supplier_invoice_items' AND COLUMN_NAME = 'purchase_order_item_id');
--> statement-breakpoint
SET @sql = IF(@fk_exists = 0 AND IFNULL(@col_coll, '') <> @po_item_id_coll, CONCAT('ALTER TABLE `supplier_invoice_items` MODIFY COLUMN `purchase_order_item_id` varchar(36) CHARACTER SET utf8mb4 COLLATE ', @po_item_id_coll, ' NOT NULL'), 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint
SET @sql = IF(@fk_exists = 0, 'ALTER TABLE `supplier_invoice_items` ADD CONSTRAINT `supplier_invoice_items_po_item_fk` FOREIGN KEY (`purchase_order_item_id`) REFERENCES `pos_purchase_order_items` (`id`) ON DELETE RESTRICT', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @col_coll = (SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'supplier_invoice_items' AND COLUMN_NAME = 'receipt_id');
--> statement-breakpoint
SET @sql = IF(IFNULL(@col_coll, '') <> @rec_id_coll, CONCAT('ALTER TABLE `supplier_invoice_items` MODIFY COLUMN `receipt_id` varchar(36) CHARACTER SET utf8mb4 COLLATE ', @rec_id_coll, ' DEFAULT NULL'), 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @col_coll = (SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'supplier_invoice_items' AND COLUMN_NAME = 'product_id');
--> statement-breakpoint
SET @sql = IF(IFNULL(@col_coll, '') <> @prod_id_coll, CONCAT('ALTER TABLE `supplier_invoice_items` MODIFY COLUMN `product_id` varchar(36) CHARACTER SET utf8mb4 COLLATE ', @prod_id_coll, ' NOT NULL'), 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @col_coll = (SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'supplier_invoice_items' AND COLUMN_NAME = 'variant_id');
--> statement-breakpoint
SET @sql = IF(IFNULL(@col_coll, '') <> @var_id_coll, CONCAT('ALTER TABLE `supplier_invoice_items` MODIFY COLUMN `variant_id` varchar(36) CHARACTER SET utf8mb4 COLLATE ', @var_id_coll, ' DEFAULT NULL'), 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
