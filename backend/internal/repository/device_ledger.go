package repository

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"infranexus/internal/domain"
)

type deviceLedgerRepository struct{ db *gorm.DB }

func (r *deviceLedgerRepository) Info(ctx context.Context, ids []uuid.UUID) (map[uuid.UUID]domain.DeviceLedgerInfo, error) {
	out := make(map[uuid.UUID]domain.DeviceLedgerInfo, len(ids))
	if len(ids) == 0 {
		return out, nil
	}
	var info []domain.DeviceLedgerInfo
	err := r.db.WithContext(ctx).Raw(`
 SELECT d.id device_id,manufacturer.name manufacturer_name,supplier.name supplier_name,
 coalesce(nullif(m.model_name,''),m.name) model_name,v.name configuration_name,
 concat_ws(' / ',w.name,s.name,b.name) location_path,r.id receipt_id,r.number receipt_number,
 o.number order_number,coalesce(o.contract_no,'') contract_number,bl.accepted_at
 FROM ast_device d
 LEFT JOIN org_company manufacturer ON manufacturer.id=d.manufacturer_id
 LEFT JOIN org_company supplier ON supplier.id=d.supplier_id
 LEFT JOIN ast_device_model_revision v ON v.id=d.device_model_revision_id
 LEFT JOIN ast_device_model m ON m.id=v.model_id
 LEFT JOIN ast_custody_location l ON l.id=d.current_custody_location_id
 LEFT JOIN dc_bin b ON b.id=l.bin_id LEFT JOIN dc_shelf s ON s.id=b.shelf_id
 LEFT JOIN dc_warehouse w ON w.id=coalesce(l.warehouse_id,s.warehouse_id)
 LEFT JOIN ast_receipt_item i ON i.id=d.source_receipt_item_id LEFT JOIN ast_receipt r ON r.id=i.receipt_id
 LEFT JOIN ast_purchase_batch o ON o.id=r.purchase_batch_id LEFT JOIN ast_receipt_baseline bl ON bl.device_id=d.id
 WHERE d.id IN ?`, ids).Scan(&info).Error
	if err != nil {
		return nil, err
	}
	for _, v := range info {
		v.Hardware = []domain.HardwareGroup{}
		out[v.DeviceID] = v
	}
	var groups []domain.HardwareGroup
	err = r.db.WithContext(ctx).Raw(`SELECT a.device_id,v.id revision_id,m.kind,m.name,v.spec,count(*) quantity
 FROM part_slot_allocation a JOIN part_item p ON p.id=a.part_item_id
 JOIN part_model_revision v ON v.id=p.part_model_revision_id JOIN part_model m ON m.id=v.model_id
 WHERE a.device_id IN ? AND a.ended_recorded_at IS NULL
 GROUP BY a.device_id,v.id,m.id ORDER BY a.device_id,m.kind,m.name,v.id`, ids).Scan(&groups).Error
	if err != nil {
		return nil, err
	}
	for _, group := range groups {
		v := out[group.DeviceID]
		v.Hardware = append(v.Hardware, group)
		out[group.DeviceID] = v
	}
	return out, nil
}

func (r *deviceLedgerRepository) OriginalHardware(ctx context.Context, baseline uuid.UUID) ([]domain.HardwareGroup, error) {
	groups := []domain.HardwareGroup{}
	err := r.db.WithContext(ctx).Raw(`SELECT i.part_model_revision_id revision_id, m.kind,
 i.snapshot->>'name' AS name, i.snapshot->'spec' AS spec, count(*) quantity
 FROM ast_receipt_baseline_item i JOIN part_model_revision v ON v.id=i.part_model_revision_id
 JOIN part_model m ON m.id=v.model_id
 WHERE i.baseline_id=? AND i.original_placement='installed'
 GROUP BY i.part_model_revision_id,m.kind,i.snapshot->>'name',i.snapshot->'spec'
 ORDER BY m.kind,name,i.part_model_revision_id`, baseline).Scan(&groups).Error
	return groups, err
}
