package repository

import (
	"context"

	"github.com/google/uuid"

	"infranexus/internal/domain"
)

func (r *mountRepository) AssetRecords(ctx context.Context) domain.ReceivingRepositories {
	return receivingRepositories(r.DB(ctx))
}

func (r *mountRepository) WorkParts(ctx context.Context, device uuid.UUID, q domain.ManagedQuery) ([]domain.WorkPartOption, int64, error) {
	db := r.DB(ctx).Table("part_item p").
		Joins("JOIN part_current_placement place ON place.part_item_id = p.id").
		Joins("JOIN part_model_revision v ON v.id = p.part_model_revision_id").
		Joins("JOIN part_model m ON m.id = v.model_id").
		Joins("LEFT JOIN part_slot_allocation a ON a.id = place.allocation_id").
		Select("p.id, p.internal_code, p.serial_number, m.name, a.slot_key")
	if device == uuid.Nil {
		db = db.Where("place.kind = 'stored' AND NOT EXISTS (SELECT 1 FROM ast_ticket_part_claim claim WHERE claim.part_id = p.id)")
	} else {
		db = db.Where("place.kind = 'installed' AND a.device_id = ? AND a.ended_recorded_at IS NULL", device)
	}
	if q.Search != "" {
		db = db.Where("strpos(lower(concat_ws(' ', p.internal_code, p.serial_number, m.name, a.slot_key)), lower(?)) > 0", q.Search)
	}
	return managedPage[domain.WorkPartOption](db, q, "m.name, p.internal_code, p.id")
}

func (r *mountRepository) CurrentIPs(ctx context.Context, device uuid.UUID) ([]domain.MountIPAllocation, error) {
	var rows []domain.MountIPAllocation
	err := r.DB(ctx).Model(&domain.MountIPAllocation{}).
		Select("ipam_allocation.*, a.subnet_id, a.network_scope_id, a.ip_integer, s.cidr, s.vlan_id, s.usage_type").
		Joins("JOIN ipam_ip_address a ON a.id = ipam_allocation.address_id").
		Joins("JOIN ipam_subnet s ON s.id = a.subnet_id").
		Where("ipam_allocation.device_id = ? AND a.allocation_state = 'in_use'", device).
		Order("a.ip_integer").Find(&rows).Error
	return rows, err
}

func (r *mountRepository) WorkPartLabels(ctx context.Context, ids []uuid.UUID) (map[uuid.UUID]string, error) {
	labels := make(map[uuid.UUID]string, len(ids))
	if len(ids) == 0 {
		return labels, nil
	}
	var rows []domain.DeviceFilterOption
	err := r.DB(ctx).Raw(`SELECT p.id, concat_ws(' · ', m.name, coalesce(nullif(p.serial_number, ''), p.internal_code)) AS label
		FROM part_item p JOIN part_model_revision v ON v.id = p.part_model_revision_id
		JOIN part_model m ON m.id = v.model_id WHERE p.id IN ?`, ids).Scan(&rows).Error
	for _, row := range rows {
		labels[row.ID] = row.Label
	}
	return labels, err
}

func (r *mountRepository) ReserveUpdates(ctx context.Context, devices []domain.MountClaim, parts []domain.WorkPartClaim, ips []domain.MountIPAllocation) error {
	db := r.DB(ctx)
	if err := writeMountRows(db, devices); err != nil {
		return err
	}
	if err := writeMountRows(db, parts); err != nil {
		return err
	}
	return writeMountRows(db, ips)
}

func (r *mountRepository) ClearUpdateClaims(ctx context.Context, order uuid.UUID) error {
	db := r.DB(ctx)
	if err := db.Where("order_id = ?", order).Delete(&domain.WorkPartClaim{}).Error; err != nil {
		return err
	}
	return db.Where("order_id = ?", order).Delete(&domain.MountClaim{}).Error
}

func (r *mountRepository) DeleteActiveIPs(ctx context.Context, ids []uuid.UUID) error {
	if len(ids) == 0 {
		return nil
	}
	return expectMountRows(r.DB(ctx).Where("address_id IN ?", ids).Delete(&domain.MountIPAllocation{}), len(ids))
}

func (r *mountRepository) ReleaseDeviceUnits(ctx context.Context, device, rack uuid.UUID, height int) error {
	q := r.DB(ctx).Where("subject_id = ? AND rack_id = ? AND state = 'in_use' AND deleted_at IS NULL", device, rack)
	return expectMountRows(q.Unscoped().Delete(&domain.RackUnitAllocation{}), height)
}
