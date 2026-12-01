ALTER TABLE `products` ADD COLUMN `publish_status` varchar(20) NOT NULL DEFAULT 'published';
--> statement-breakpoint
ALTER TABLE `products` ADD COLUMN `scheduled_publish_at` timestamp NULL DEFAULT NULL;
--> statement-breakpoint
ALTER TABLE `products` ADD COLUMN `published_at` timestamp NULL DEFAULT NULL;
--> statement-breakpoint
ALTER TABLE `products` ADD COLUMN `archived_at` timestamp NULL DEFAULT NULL;
--> statement-breakpoint
UPDATE `products` SET `publish_status` = 'draft' WHERE `status` = 'inactive';
--> statement-breakpoint
UPDATE `products` SET `published_at` = `created_at` WHERE `status` = 'active' AND `published_at` IS NULL;
--> statement-breakpoint
CREATE INDEX `products_publish_status_idx` ON `products` (`publish_status`,`scheduled_publish_at`);
