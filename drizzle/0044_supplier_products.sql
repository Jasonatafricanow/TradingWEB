CREATE TABLE IF NOT EXISTS `supplier_products` (
	`id` varchar(36) NOT NULL DEFAULT (uuid()),
	`supplier_id` varchar(36) NOT NULL,
	`product_id` varchar(36) NOT NULL,
	`variant_id` varchar(36) DEFAULT NULL,
	`supplier_sku` varchar(100) DEFAULT NULL,
	`purchase_unit` varchar(40) NOT NULL DEFAULT 'unit',
	`pack_size` int NOT NULL DEFAULT '1',
	`moq` int NOT NULL DEFAULT '1',
	`unit_price` decimal(12,2) NOT NULL,
	`currency` varchar(8) NOT NULL DEFAULT 'MZN',
	`lead_time_days` int DEFAULT NULL,
	`effective_from` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
	`is_preferred` tinyint(1) NOT NULL DEFAULT '0',
	`is_active` tinyint(1) NOT NULL DEFAULT '1',
	`notes` text,
	`created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
	`updated_at` timestamp NULL DEFAULT NULL,
	PRIMARY KEY (`id`),
	KEY `sp_supplier_active_idx` (`supplier_id`,`is_active`),
	KEY `sp_product_variant_idx` (`product_id`,`variant_id`),
	KEY `sp_supplier_sku_idx` (`supplier_sku`),
	CONSTRAINT `sp_pack_size_check` CHECK (`pack_size` > 0),
	CONSTRAINT `sp_moq_check` CHECK (`moq` > 0),
	CONSTRAINT `sp_unit_price_check` CHECK (`unit_price` >= 0)
);
--> statement-breakpoint

SET @db = DATABASE();
--> statement-breakpoint

SET @sup_id_coll = IFNULL((SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'suppliers' AND COLUMN_NAME = 'id'), @@collation_database);
--> statement-breakpoint
SET @fk_exists = (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = @db AND TABLE_NAME = 'supplier_products' AND CONSTRAINT_NAME = 'sp_supplier_fk' AND CONSTRAINT_TYPE = 'FOREIGN KEY');
--> statement-breakpoint
SET @col_coll = (SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'supplier_products' AND COLUMN_NAME = 'supplier_id');
--> statement-breakpoint
SET @sql = IF(@fk_exists = 0 AND IFNULL(@col_coll, '') <> @sup_id_coll, CONCAT('ALTER TABLE `supplier_products` MODIFY COLUMN `supplier_id` varchar(36) CHARACTER SET utf8mb4 COLLATE ', @sup_id_coll, ' NOT NULL'), 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint
SET @sql = IF(@fk_exists = 0, 'ALTER TABLE `supplier_products` ADD CONSTRAINT `sp_supplier_fk` FOREIGN KEY (`supplier_id`) REFERENCES `suppliers` (`id`) ON DELETE CASCADE', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @prod_id_coll = IFNULL((SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'products' AND COLUMN_NAME = 'id'), @@collation_database);
--> statement-breakpoint
SET @fk_exists = (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = @db AND TABLE_NAME = 'supplier_products' AND CONSTRAINT_NAME = 'sp_product_fk' AND CONSTRAINT_TYPE = 'FOREIGN KEY');
--> statement-breakpoint
SET @col_coll = (SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'supplier_products' AND COLUMN_NAME = 'product_id');
--> statement-breakpoint
SET @sql = IF(@fk_exists = 0 AND IFNULL(@col_coll, '') <> @prod_id_coll, CONCAT('ALTER TABLE `supplier_products` MODIFY COLUMN `product_id` varchar(36) CHARACTER SET utf8mb4 COLLATE ', @prod_id_coll, ' NOT NULL'), 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint
SET @sql = IF(@fk_exists = 0, 'ALTER TABLE `supplier_products` ADD CONSTRAINT `sp_product_fk` FOREIGN KEY (`product_id`) REFERENCES `products` (`id`) ON DELETE CASCADE', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @var_id_coll = IFNULL((SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'product_variants' AND COLUMN_NAME = 'id'), @@collation_database);
--> statement-breakpoint
SET @fk_exists = (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = @db AND TABLE_NAME = 'supplier_products' AND CONSTRAINT_NAME = 'sp_variant_fk' AND CONSTRAINT_TYPE = 'FOREIGN KEY');
--> statement-breakpoint
SET @col_coll = (SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'supplier_products' AND COLUMN_NAME = 'variant_id');
--> statement-breakpoint
SET @sql = IF(@fk_exists = 0 AND IFNULL(@col_coll, '') <> @var_id_coll, CONCAT('ALTER TABLE `supplier_products` MODIFY COLUMN `variant_id` varchar(36) CHARACTER SET utf8mb4 COLLATE ', @var_id_coll, ' DEFAULT NULL'), 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint
SET @sql = IF(@fk_exists = 0, 'ALTER TABLE `supplier_products` ADD CONSTRAINT `sp_variant_fk` FOREIGN KEY (`variant_id`) REFERENCES `product_variants` (`id`) ON DELETE CASCADE', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
