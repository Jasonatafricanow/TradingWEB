-- Composite indexes for high-frequency storefront, admin analytics, inventory ledger,
-- purchase order scorecard, audit log, and POS session revocation queries.
-- Idempotent via information_schema.STATISTICS so re-runs and partial environments succeed.

SET @db = DATABASE();
--> statement-breakpoint

-- 1. products (status, created_at)
SET @idx = (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'products' AND INDEX_NAME = 'products_status_created_idx');
--> statement-breakpoint
SET @sql = IF(@idx = 0, 'CREATE INDEX `products_status_created_idx` ON `products` (`status`, `created_at`)', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

-- 2. products (status, category_id)
SET @idx = (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'products' AND INDEX_NAME = 'products_status_category_idx');
--> statement-breakpoint
SET @sql = IF(@idx = 0, 'CREATE INDEX `products_status_category_idx` ON `products` (`status`, `category_id`)', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

-- 3. orders (status, created_at)
SET @idx = (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'orders' AND INDEX_NAME = 'orders_status_created_idx');
--> statement-breakpoint
SET @sql = IF(@idx = 0, 'CREATE INDEX `orders_status_created_idx` ON `orders` (`status`, `created_at`)', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

-- 4. orders (store_id, status, created_at)
SET @idx = (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'orders' AND INDEX_NAME = 'orders_store_status_created_idx');
--> statement-breakpoint
SET @sql = IF(@idx = 0, 'CREATE INDEX `orders_store_status_created_idx` ON `orders` (`store_id`, `status`, `created_at`)', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

-- 5. inventory (warehouse_id)
SET @idx = (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'inventory' AND INDEX_NAME = 'inventory_warehouse_id_idx');
--> statement-breakpoint
SET @sql = IF(@idx = 0, 'CREATE INDEX `inventory_warehouse_id_idx` ON `inventory` (`warehouse_id`)', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

-- 6. inventory (store_id, stock)
SET @idx = (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'inventory' AND INDEX_NAME = 'inventory_store_stock_idx');
--> statement-breakpoint
SET @sql = IF(@idx = 0, 'CREATE INDEX `inventory_store_stock_idx` ON `inventory` (`store_id`, `stock`)', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

-- 7. inventory_transactions (product_id, created_at)
SET @idx = (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'inventory_transactions' AND INDEX_NAME = 'inv_tx_product_created_idx');
--> statement-breakpoint
SET @sql = IF(@idx = 0, 'CREATE INDEX `inv_tx_product_created_idx` ON `inventory_transactions` (`product_id`, `created_at`)', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

-- 8. inventory_transactions (warehouse_id, created_at)
SET @idx = (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'inventory_transactions' AND INDEX_NAME = 'inv_tx_warehouse_created_idx');
--> statement-breakpoint
SET @sql = IF(@idx = 0, 'CREATE INDEX `inv_tx_warehouse_created_idx` ON `inventory_transactions` (`warehouse_id`, `created_at`)', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

-- 9. inventory_transactions (store_id, created_at)
SET @idx = (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'inventory_transactions' AND INDEX_NAME = 'inv_tx_store_created_idx');
--> statement-breakpoint
SET @sql = IF(@idx = 0, 'CREATE INDEX `inv_tx_store_created_idx` ON `inventory_transactions` (`store_id`, `created_at`)', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

-- 10. inventory_transactions (type, created_at)
SET @idx = (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'inventory_transactions' AND INDEX_NAME = 'inv_tx_type_created_idx');
--> statement-breakpoint
SET @sql = IF(@idx = 0, 'CREATE INDEX `inv_tx_type_created_idx` ON `inventory_transactions` (`type`, `created_at`)', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

-- 11. pos_purchase_orders (supplier_id, status, created_at)
SET @idx = (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'pos_purchase_orders' AND INDEX_NAME = 'pos_purchase_orders_supplier_status_idx');
--> statement-breakpoint
SET @sql = IF(@idx = 0, 'CREATE INDEX `pos_purchase_orders_supplier_status_idx` ON `pos_purchase_orders` (`supplier_id`, `status`, `created_at`)', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

-- 12. audit_logs (entity_type, created_at)
SET @idx = (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'audit_logs' AND INDEX_NAME = 'al_entity_created_idx');
--> statement-breakpoint
SET @sql = IF(@idx = 0, 'CREATE INDEX `al_entity_created_idx` ON `audit_logs` (`entity_type`, `created_at`)', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

-- 13. pos_operator_sessions (account_user_id, revoked_at)
SET @idx = (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'pos_operator_sessions' AND INDEX_NAME = 'pos_operator_sessions_account_revoked_idx');
--> statement-breakpoint
SET @sql = IF(@idx = 0, 'CREATE INDEX `pos_operator_sessions_account_revoked_idx` ON `pos_operator_sessions` (`account_user_id`, `revoked_at`)', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
