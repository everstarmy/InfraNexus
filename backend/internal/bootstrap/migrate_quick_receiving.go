package bootstrap

import "gorm.io/gorm"

func migrateQuickReceiving(tx *gorm.DB) error {
	return tx.Exec(`
CREATE TABLE ast_quick_item (
 id uuid PRIMARY KEY, version bigint NOT NULL DEFAULT 1, created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL,
 order_id uuid NOT NULL REFERENCES ast_purchase_batch(id), line_id uuid NOT NULL REFERENCES ast_purchase_line(id),
 manufacturer_id uuid NOT NULL REFERENCES org_company(id), serial_number varchar(128) NOT NULL, normalized_sn varchar(128) NOT NULL,
 location_id uuid NOT NULL REFERENCES ast_custody_location(id), operator_id uuid NOT NULL REFERENCES users(id),
 photo_count integer NOT NULL DEFAULT 0 CHECK(photo_count BETWEEN 0 AND 20), receipt_id uuid REFERENCES ast_receipt(id),
 UNIQUE(order_id,manufacturer_id,normalized_sn));
CREATE UNIQUE INDEX ux_quick_pending_sn ON ast_quick_item(manufacturer_id,normalized_sn) WHERE receipt_id IS NULL;
CREATE INDEX ix_quick_order_items ON ast_quick_item(order_id,created_at DESC,id DESC);
CREATE TABLE ast_quick_photo (
 id uuid PRIMARY KEY, version bigint NOT NULL DEFAULT 1, created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL,
 item_id uuid NOT NULL REFERENCES ast_quick_item(id) ON DELETE CASCADE, filename varchar(255) NOT NULL, mime text NOT NULL,
 sha256 varchar(64) NOT NULL, operator_id uuid NOT NULL REFERENCES users(id), content bytea NOT NULL);
CREATE INDEX ix_quick_photo_item ON ast_quick_photo(item_id);`).Error
}
