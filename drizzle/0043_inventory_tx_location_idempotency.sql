-- Guarded idempotent migration: location columns & idempotency key on inventory_transactions

SET @db = DATABASE();
--> statement-breakpoint

SET @inv_id_coll = IFNULL(
	(SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'inventory' AND COLUMN_NAME = 'id'),
	@@collation_database
);
--> statement-breakpoint
SET @store_id_coll = IFNULL(
	(SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'stores' AND COLUMN_NAME = 'id'),
	@@collation_database
);
--> statement-breakpoint
SET @wh_id_coll = IFNULL(
	(SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'warehouses' AND COLUMN_NAME = 'id'),
	@@collation_database
);
--> statement-breakpoint

SET @exists = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'inventory_transactions' AND COLUMN_NAME = 'inventory_id');
--> statement-breakpoint
SET @sql = IF(
	@exists = 0,
	CONCAT('ALTER TABLE `inventory_transactions` ADD COLUMN `inventory_id` varchar(36) CHARACTER SET utf8mb4 COLLATE ', @inv_id_coll, ' NULL'),
	'SELECT "skip" AS s'
);
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @exists = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'inventory_transactions' AND COLUMN_NAME = 'store_id');
--> statement-breakpoint
SET @sql = IF(
	@exists = 0,
	CONCAT('ALTER TABLE `inventory_transactions` ADD COLUMN `store_id` varchar(36) CHARACTER SET utf8mb4 COLLATE ', @store_id_coll, ' NULL'),
	'SELECT "skip" AS s'
);
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @exists = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'inventory_transactions' AND COLUMN_NAME = 'warehouse_id');
--> statement-breakpoint
SET @sql = IF(
	@exists = 0,
	CONCAT('ALTER TABLE `inventory_transactions` ADD COLUMN `warehouse_id` varchar(36) CHARACTER SET utf8mb4 COLLATE ', @wh_id_coll, ' NULL'),
	'SELECT "skip" AS s'
);
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @exists = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'inventory_transactions' AND COLUMN_NAME = 'idempotency_key');
--> statement-breakpoint
SET @sql = IF(
	@exists = 0,
	'ALTER TABLE `inventory_transactions` ADD COLUMN `idempotency_key` varchar(128) NULL',
	'SELECT "skip" AS s'
);
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @exists = (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'inventory_transactions' AND INDEX_NAME = 'inv_tx_inventory_idx');
--> statement-breakpoint
SET @sql = IF(@exists = 0, 'CREATE INDEX `inv_tx_inventory_idx` ON `inventory_transactions` (`inventory_id`)', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @exists = (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'inventory_transactions' AND INDEX_NAME = 'inv_tx_store_idx');
--> statement-breakpoint
SET @sql = IF(@exists = 0, 'CREATE INDEX `inv_tx_store_idx` ON `inventory_transactions` (`store_id`)', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @exists = (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'inventory_transactions' AND INDEX_NAME = 'inv_tx_warehouse_idx');
--> statement-breakpoint
SET @sql = IF(@exists = 0, 'CREATE INDEX `inv_tx_warehouse_idx` ON `inventory_transactions` (`warehouse_id`)', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @exists = (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'inventory_transactions' AND INDEX_NAME = 'inv_tx_idempotency_unique');
--> statement-breakpoint
SET @sql = IF(@exists = 0, 'CREATE UNIQUE INDEX `inv_tx_idempotency_unique` ON `inventory_transactions` (`idempotency_key`)', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
