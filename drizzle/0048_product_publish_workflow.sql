-- Guarded idempotent migration: product publish workflow columns and index

SET @db = DATABASE();
--> statement-breakpoint

SET @added_pub = (SELECT COUNT(*) = 0 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'products' AND COLUMN_NAME = 'publish_status');
--> statement-breakpoint
SET @sql = IF(@added_pub = 1, 'ALTER TABLE `products` ADD COLUMN `publish_status` varchar(20) NOT NULL DEFAULT ''published''', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @exists = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'products' AND COLUMN_NAME = 'scheduled_publish_at');
--> statement-breakpoint
SET @sql = IF(@exists = 0, 'ALTER TABLE `products` ADD COLUMN `scheduled_publish_at` timestamp NULL DEFAULT NULL', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @exists = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'products' AND COLUMN_NAME = 'published_at');
--> statement-breakpoint
SET @sql = IF(@exists = 0, 'ALTER TABLE `products` ADD COLUMN `published_at` timestamp NULL DEFAULT NULL', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

SET @exists = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'products' AND COLUMN_NAME = 'archived_at');
--> statement-breakpoint
SET @sql = IF(@exists = 0, 'ALTER TABLE `products` ADD COLUMN `archived_at` timestamp NULL DEFAULT NULL', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
--> statement-breakpoint

UPDATE `products` SET `publish_status` = 'draft' WHERE `status` = 'inactive' AND @added_pub = 1;
--> statement-breakpoint

UPDATE `products` SET `published_at` = `created_at` WHERE `status` = 'active' AND `published_at` IS NULL;
--> statement-breakpoint

SET @exists = (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'products' AND INDEX_NAME = 'products_publish_status_idx');
--> statement-breakpoint
SET @sql = IF(@exists = 0, 'CREATE INDEX `products_publish_status_idx` ON `products` (`publish_status`,`scheduled_publish_at`)', 'SELECT "skip" AS s');
--> statement-breakpoint
PREPARE stmt FROM @sql;
--> statement-breakpoint
EXECUTE stmt;
--> statement-breakpoint
DEALLOCATE PREPARE stmt;
