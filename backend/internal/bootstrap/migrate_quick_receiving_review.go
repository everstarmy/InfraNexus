package bootstrap

import "gorm.io/gorm"

func migrateQuickReceivingReview(tx *gorm.DB) error {
	return tx.Exec(`
ALTER TABLE ast_quick_item
 ADD COLUMN review_item_id uuid UNIQUE REFERENCES ast_receipt_item(id),
 ADD CONSTRAINT ck_quick_review_receipt CHECK (review_item_id IS NULL OR receipt_id IS NOT NULL);
DROP INDEX ux_quick_pending_sn;
CREATE UNIQUE INDEX ux_quick_pending_sn ON ast_quick_item (manufacturer_id, normalized_sn)
 WHERE receipt_id IS NULL OR review_item_id IS NOT NULL;
CREATE INDEX ix_quick_review_receipt ON ast_quick_item (receipt_id) WHERE review_item_id IS NOT NULL;
`).Error
}
