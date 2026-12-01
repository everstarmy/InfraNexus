package repository

import (
	"context"
	"strings"

	"gorm.io/gorm"

	"infranexus/internal/domain"
)

func serverHardwareKind(kind string) bool {
	switch kind {
	case "cpu", "memory", "disk", "nic", "hba", "controller":
		return true
	}
	return false
}

func deviceLedgerFilter(query *gorm.DB, f domain.AssetFilter) (*gorm.DB, bool, error) {
	if kind, ok := strings.CutSuffix(f.Field, "_model_id"); ok && serverHardwareKind(kind) {
		return query.Where(`EXISTS (
			SELECT 1 FROM part_slot_allocation a
			JOIN part_item p ON p.id = a.part_item_id
			JOIN part_model_revision v ON v.id = p.part_model_revision_id
			JOIN part_model m ON m.id = v.model_id
			WHERE a.device_id = ast_device.id AND a.ended_recorded_at IS NULL AND m.id = ? AND m.kind = ?
		)`, f.Value, kind), true, nil
	}
	switch f.Field {
	case "renewal_progress":
		return query.Where("EXISTS (SELECT 1 FROM active_device_renewals a WHERE a.device_id=ast_device.id) = ?", f.Value), true, nil
	case "renewal_bucket":
		return query.Where("ast_device.id IN (SELECT device_id FROM device_warranty_renewal WHERE bucket=?)", f.Value), true, nil
	case "renewal_group":
		return query.Where("ast_device.id IN (SELECT device_id FROM device_warranty_renewal WHERE group_key=?)", f.Value), true, nil
	case "purchase_batch_id":
		return query.Where(`source_receipt_item_id IN (
			SELECT i.id FROM ast_receipt_item i JOIN ast_receipt r ON r.id = i.receipt_id WHERE r.purchase_batch_id = ?
		)`, f.Value), true, nil
	case "room_id", "rack_id":
		base := `EXISTS (
			SELECT 1 FROM dc_rack_unit_allocation u JOIN dc_location rack ON rack.uid = u.rack_id
			WHERE u.subject_id = ast_device.id AND u.state = 'in_use' AND u.deleted_at IS NULL AND `
		if f.Field == "rack_id" {
			return query.Where(base+"rack.uid = ?)", f.Value), true, nil
		}
		return query.Where(base+"rack.parent = ?)", f.Value), true, nil
	case "management_ip":
		return query.Where(`EXISTS (
			SELECT 1 FROM ipam_allocation a JOIN ipam_ip_address i ON i.id = a.address_id
			WHERE a.device_id = ast_device.id AND i.ip_integer = ? AND i.allocation_state = 'in_use'
			 AND a.role IN ('primary_management', 'backup_management')
		)`, f.Value), true, nil
	case "warranty_contract_no":
		return query.Where("ast_device.warranty_contract_no = ?", f.Value), true, nil
	case "warranty_end_from":
		return query.Where("warranty_end_date >= ?", f.Value), true, nil
	case "warranty_end_to":
		return query.Where("warranty_end_date <= ?", f.Value), true, nil
	case "warranty_months":
		return query.Where("warranty_months = ? AND warranty_end_date IS NOT NULL", f.Value), true, nil
	case "warranty_state":
		switch f.Value {
		case "active":
			return query.Where("warranty_end_date >= CURRENT_DATE AND (warranty_start_date IS NULL OR warranty_start_date <= CURRENT_DATE)"), true, nil
		case "expiring":
			return query.Where("warranty_end_date BETWEEN CURRENT_DATE AND CURRENT_DATE + 30 AND (warranty_start_date IS NULL OR warranty_start_date <= CURRENT_DATE)"), true, nil
		case "expired":
			return query.Where("warranty_end_date < CURRENT_DATE"), true, nil
		case "pending":
			return query.Where("warranty_start_date > CURRENT_DATE AND warranty_end_date IS NOT NULL"), true, nil
		case "unset":
			return query.Where("warranty_end_date IS NULL AND warranty_months = 0"), true, nil
		}
	}
	return query, false, nil
}

func (r *deviceLedgerRepository) FilterOptions(ctx context.Context, q domain.DeviceFilterQuery) (domain.AssetRows[domain.DeviceFilterOption], error) {
	out := domain.AssetRows[domain.DeviceFilterOption]{Items: []domain.DeviceFilterOption{}, Page: q.Page, PageSize: q.PageSize}
	var source string
	var args []any
	switch q.Kind {
	case "order":
		source = `SELECT b.id, concat_ws(' · ', b.number, b.name) AS label FROM ast_purchase_batch b
			WHERE EXISTS (
				SELECT 1 FROM ast_receipt r JOIN ast_receipt_item i ON i.receipt_id = r.id
				JOIN ast_device d ON d.source_receipt_item_id = i.id
				JOIN ast_device_model_revision v ON v.id = d.device_model_revision_id
				JOIN ast_device_model m ON m.id = v.model_id AND m.category = 'server'
				WHERE r.purchase_batch_id = b.id
			)`
	case "warehouse":
		source = `SELECT w.id, concat_ws(' / ', dc.name, w.name) AS label FROM dc_warehouse w
			LEFT JOIN dc_location dc ON dc.uid = w.datacenter_id WHERE w.deleted_at IS NULL`
	case "room", "rack":
		source = `SELECT n.uid AS id, concat_ws(' / ', gg.name, g.name, p.name, n.name) AS label
			FROM dc_location n
			LEFT JOIN dc_location p ON p.uid = n.parent
			LEFT JOIN dc_location g ON g.uid = p.parent
			LEFT JOIN dc_location gg ON gg.uid = g.parent
			WHERE n.type = ? AND n.deleted_at IS NULL`
		args = []any{q.Kind}
		if q.RoomID != nil {
			source += " AND n.parent = ?"
			args = append(args, *q.RoomID)
		}
	default:
		if !serverHardwareKind(q.Kind) {
			return out, &domain.ReceivingError{Reason: "VALIDATION_FAILED", Message: "筛选选项类型无效"}
		}
		source = `SELECT m.id, concat_ws(' · ', m.name, nullif(m.part_no, '')) AS label
			FROM part_model m WHERE m.kind = ? AND EXISTS (
				SELECT 1 FROM part_model_revision v JOIN part_item p ON p.part_model_revision_id = v.id
				JOIN part_slot_allocation a ON a.part_item_id = p.id AND a.ended_recorded_at IS NULL
				JOIN ast_device d ON d.id = a.device_id
				JOIN ast_device_model_revision dv ON dv.id = d.device_model_revision_id
				JOIN ast_device_model dm ON dm.id = dv.model_id AND dm.category = 'server'
				WHERE v.model_id = m.id
			)`
		args = []any{q.Kind}
	}
	query := r.db.WithContext(ctx).Table("("+source+") AS option", args...)
	if q.ID != nil {
		query = query.Where("id = ?", *q.ID)
	}
	if q.Search != "" {
		query = query.Where("strpos(lower(label), lower(?)) > 0", q.Search)
	}
	if err := query.Count(&out.Total).Error; err != nil {
		return out, err
	}
	err := query.Order("label, id").Offset((q.Page - 1) * q.PageSize).Limit(q.PageSize).Find(&out.Items).Error
	return out, err
}
