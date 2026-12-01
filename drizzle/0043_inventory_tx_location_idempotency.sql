ALTER TABLE `inventory_transactions`
	ADD COLUMN `inventory_id` varchar(36) NULL,
	ADD COLUMN `store_id` varchar(36) NULL,
	ADD COLUMN `warehouse_id` varchar(36) NULL,
	ADD COLUMN `idempotency_key` varchar(128) NULL;
--> statement-breakpoint
CREATE INDEX `inv_tx_inventory_idx` ON `inventory_transactions` (`inventory_id`);
--> statement-breakpoint
CREATE INDEX `inv_tx_store_idx` ON `inventory_transactions` (`store_id`);
--> statement-breakpoint
CREATE INDEX `inv_tx_warehouse_idx` ON `inventory_transactions` (`warehouse_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `inv_tx_idempotency_unique` ON `inventory_transactions` (`idempotency_key`);
