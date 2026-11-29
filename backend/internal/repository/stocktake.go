package repository

import (
	"context"

	"gorm.io/gorm"

	"infranexus/internal/domain"
)

type stocktakeReader struct{ db *gorm.DB }

// Warehouse counts include its unbinned stock and all child bins.
func (r stocktakeReader) locations(ctx context.Context, c *domain.Stocktake) *gorm.DB {
	q := r.db.WithContext(ctx).Table("ast_custody_location l").Select("l.id")
	if c.BinID != nil {
		return q.Where("l.bin_id = ?", *c.BinID)
	}
	return q.Where("l.warehouse_id = ? OR l.bin_id IN (SELECT b.id FROM dc_bin b JOIN dc_shelf s ON s.id=b.shelf_id WHERE s.warehouse_id=?)", c.WarehouseID, c.WarehouseID)
}

func (r stocktakeReader) disks(ctx context.Context) *gorm.DB {
	return r.db.WithContext(ctx).Table("part_item p").
		Joins("JOIN part_model_revision rev ON rev.id=p.part_model_revision_id JOIN part_model model ON model.id=rev.model_id JOIN part_current_placement place ON place.part_item_id=p.id").
		Where("model.kind='disk'").
		Select("p.id,p.internal_code AS code,COALESCE(p.serial_number,'') AS serial,place.kind").Order("p.internal_code")
}

func (r stocktakeReader) Disks(ctx context.Context, c *domain.Stocktake) ([]domain.CountDisk, error) {
	out := []domain.CountDisk{}
	err := r.disks(ctx).Where("place.kind IN ('stored','quarantined') AND place.custody_location_id IN (?)", r.locations(ctx, c)).Scan(&out).Error
	return out, err
}

func (r stocktakeReader) Match(ctx context.Context, c *domain.Stocktake, label string) ([]domain.CountMatch, error) {
	var out []domain.CountMatch
	err := r.disks(ctx).
		Select("p.id,p.internal_code AS code,COALESCE(p.serial_number,'') AS serial,place.kind,place.id AS placement_id,place.version AS placement_version,place.custody_location_id,COALESCE(place.custody_location_id IN (?),false) AS in_scope", r.locations(ctx, c)).Where("p.normalized_sn=? OR upper(p.internal_code)=?", label, label).Limit(2).Scan(&out).Error
	return out, err
}

func (r stocktakeReader) Debt(ctx context.Context, c *domain.Stocktake) ([]domain.CountDebt, error) {
	out := []domain.CountDebt{}
	err := r.db.WithContext(ctx).Table("ast_warranty_repair w").
		Joins("JOIN part_item p ON p.id=w.installed_id JOIN part_model_revision rev ON rev.id=p.part_model_revision_id JOIN part_model m ON m.id=rev.model_id").
		Where("m.kind='disk' AND w.supply='stock' AND w.received_id IS NULL AND w.restock_location_id IN (?)", r.locations(ctx, c)).
		Select("w.id,w.vendor,COALESCE(p.serial_number,p.internal_code) AS installed_code").Order("w.id").Scan(&out).Error
	return out, err
}

func (r stocktakeReader) Movements(ctx context.Context, c *domain.Stocktake) ([]domain.CountMovement, error) {
	out := []domain.CountMovement{}
	loc := r.locations(ctx, c)
	err := r.db.WithContext(ctx).Table("part_movement_event e").
		Joins("JOIN ast_asset_action action ON action.id=e.action_id").
		Joins("JOIN part_item p ON p.id=e.part_item_id JOIN part_model_revision rev ON rev.id=p.part_model_revision_id JOIN part_model m ON m.id=rev.model_id").
		Where("m.kind='disk' AND e.recorded_at >= ? AND (e.to_custody_location_id IN (?) OR e.from_custody_location_id IN (?))", c.CreatedAt, loc, loc).
		Select("e.id,action.after->>'order_id' AS order_id,action.receipt_id,p.id AS part_id,COALESCE(p.serial_number,p.internal_code) AS label,e.event_type,COALESCE(e.to_custody_location_id IN (?),false) AS incoming,e.recorded_at", loc).Order("e.recorded_at,e.id").Scan(&out).Error
	return out, err
}
