CREATE TABLE IF NOT EXISTS `admin_saved_views` (
	`id` varchar(36) NOT NULL DEFAULT (uuid()),
	`scope` varchar(40) NOT NULL DEFAULT 'products',
	`name` varchar(120) NOT NULL,
	`filters` json NOT NULL,
	`created_by` varchar(36) DEFAULT NULL,
	`created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
	`updated_at` timestamp NULL DEFAULT NULL,
	PRIMARY KEY (`id`),
	KEY `admin_saved_views_scope_idx` (`scope`,`created_at`)
);
