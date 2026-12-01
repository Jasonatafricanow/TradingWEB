ALTER TABLE `pos_purchase_order_items`
	ADD COLUMN `rejected_qty` int NOT NULL DEFAULT '0',
	ADD CONSTRAINT `pos_purchase_order_items_rejected_qty_check` CHECK (`rejected_qty` >= 0),
	ADD CONSTRAINT `pos_purchase_order_items_total_qty_check` CHECK (`received_qty` + `rejected_qty` <= `ordered_qty`);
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
	KEY `pos_po_receipts_po_idx` (`purchase_order_id`,`received_at`),
	CONSTRAINT `pos_po_receipts_po_fk` FOREIGN KEY (`purchase_order_id`) REFERENCES `pos_purchase_orders` (`id`) ON DELETE CASCADE,
	CONSTRAINT `pos_po_receipts_warehouse_fk` FOREIGN KEY (`warehouse_id`) REFERENCES `warehouses` (`id`),
	CONSTRAINT `pos_po_receipts_store_fk` FOREIGN KEY (`store_id`) REFERENCES `stores` (`id`),
	CONSTRAINT `pos_po_receipts_received_by_fk` FOREIGN KEY (`received_by`) REFERENCES `staff` (`id`),
	CONSTRAINT `pos_po_receipts_approved_by_fk` FOREIGN KEY (`approved_by`) REFERENCES `staff` (`id`)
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
	CONSTRAINT `pos_po_receipt_items_receipt_fk` FOREIGN KEY (`receipt_id`) REFERENCES `pos_purchase_receipts` (`id`) ON DELETE CASCADE,
	CONSTRAINT `pos_po_receipt_items_po_item_fk` FOREIGN KEY (`purchase_order_item_id`) REFERENCES `pos_purchase_order_items` (`id`) ON DELETE CASCADE,
	CONSTRAINT `pos_po_receipt_items_product_fk` FOREIGN KEY (`product_id`) REFERENCES `products` (`id`),
	CONSTRAINT `pos_po_receipt_items_variant_fk` FOREIGN KEY (`variant_id`) REFERENCES `product_variants` (`id`),
	CONSTRAINT `pos_po_receipt_items_accepted_check` CHECK (`accepted_qty` >= 0),
	CONSTRAINT `pos_po_receipt_items_rejected_check` CHECK (`rejected_qty` >= 0)
);
