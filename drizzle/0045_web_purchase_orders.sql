ALTER TABLE `pos_purchase_orders`
	DROP CHECK `pos_purchase_orders_status_check`,
	MODIFY COLUMN `store_id` varchar(36) NULL,
	ADD COLUMN `expected_arrival_at` timestamp NULL,
	ADD COLUMN `payment_terms` varchar(120) NULL,
	ADD COLUMN `currency` varchar(8) NOT NULL DEFAULT 'MZN',
	ADD COLUMN `notes` text NULL,
	ADD COLUMN `confirmed_at` timestamp NULL,
	ADD COLUMN `confirmed_by` varchar(36) NULL,
	ADD COLUMN `cancelled_at` timestamp NULL,
	ADD COLUMN `updated_at` timestamp NULL,
	ADD CONSTRAINT `pos_purchase_orders_confirmed_by_fk` FOREIGN KEY (`confirmed_by`) REFERENCES `staff` (`id`),
	ADD CONSTRAINT `pos_purchase_orders_status_check` CHECK (`status` IN ('draft', 'ordered', 'partially_received', 'received', 'cancelled'));
--> statement-breakpoint
CREATE INDEX `pos_purchase_orders_eta_idx` ON `pos_purchase_orders` (`expected_arrival_at`);
--> statement-breakpoint
ALTER TABLE `pos_purchase_order_items`
	ADD COLUMN `supplier_product_id` varchar(36) NULL,
	ADD COLUMN `supplier_sku` varchar(100) NULL,
	ADD COLUMN `purchase_unit` varchar(40) NOT NULL DEFAULT 'unit',
	ADD COLUMN `pack_size` int NOT NULL DEFAULT '1',
	ADD COLUMN `purchase_qty` int NOT NULL DEFAULT '1',
	ADD COLUMN `pack_price` decimal(12,2) NULL,
	ADD COLUMN `currency` varchar(8) NOT NULL DEFAULT 'MZN',
	ADD COLUMN `line_total` decimal(14,2) NULL;
