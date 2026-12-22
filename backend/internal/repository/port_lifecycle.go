package repository

import (
	"context"
	"strings"
	"time"

	"github.com/google/uuid"

	"infranexus/internal/domain"
)

func (r portRepository) Installations(ctx context.Context, device uuid.UUID) ([]domain.PortInstallation, error) {
	var rows []domain.PortInstallation
	err := r.db.WithContext(ctx).Raw(`SELECT a.id,a.part_item_id,a.start_action_id,a.slot_key,m.kind,b.port_id
 FROM part_slot_allocation a JOIN part_current_placement cp ON cp.allocation_id=a.id AND cp.part_item_id=a.part_item_id AND cp.kind='installed'
 JOIN part_item i ON i.id=a.part_item_id JOIN part_model_revision v ON v.id=i.part_model_revision_id
 JOIN part_model m ON m.id=v.model_id
 LEFT JOIN cab_port_module b ON b.allocation_id=a.id
 WHERE a.device_id=? AND a.ended_recorded_at IS NULL AND m.kind IN ('optical_module','nic','hba','controller','other')
 ORDER BY a.id`, device).Scan(&rows).Error
	return rows, err
}

func (r portRepository) BindModules(ctx context.Context, rows []domain.PortModule) error {
	if len(rows) == 0 {
		return nil
	}
	return r.db.WithContext(ctx).CreateInBatches(&rows, 256).Error
}

func (r portRepository) EndInstallations(ctx context.Context, device uuid.UUID, allocations []uuid.UUID, at time.Time) error {
	if len(allocations) == 0 {
		return nil
	}
	db := r.db.WithContext(ctx)
	if err := db.Model(&domain.PortModule{}).Where("device_id=? AND allocation_id IN ? AND valid_until IS NULL", device, allocations).Update("valid_until", at).Error; err != nil {
		return err
	}
	return db.Exec(`UPDATE cab_device_port SET valid_until=?,version=version+1 WHERE device_id=? AND allocation_id IN ? AND valid_until IS NULL`, at, device, allocations).Error
}

// Keep module installations separate from channel observations. A split socket
// has only one module, independent of its number of channels or record versions.
const portHistorySQL = `(
 SELECT coalesce(f.id,t.id) AS id,'port' AS kind,p.device_id,p.id port_id,p.port_name,p.slot_key,
 p.part_item_id,p.allocation_id,p.valid_from,p.valid_until,t.number,f.wwpn,f.mac,f.module_sn,f.source,f.observed_at,f.version record_version
 FROM cab_device_port p JOIN cab_termination t ON t.device_port_id=p.id LEFT JOIN cab_port_record f ON f.termination_id=t.id
 UNION ALL
 SELECT b.id,'module',p.device_id,p.id,p.port_name,a.slot_key,b.part_item_id,b.allocation_id,b.valid_from,b.valid_until,
 NULL,NULL,NULL,i.serial_number,NULL,NULL,NULL
 FROM cab_port_module b JOIN cab_device_port p ON p.id=b.port_id JOIN part_item i ON i.id=b.part_item_id
 JOIN part_slot_allocation a ON a.id=b.allocation_id
 ) h JOIN ast_device d ON d.id=h.device_id
 LEFT JOIN part_item item ON item.id=h.part_item_id
 LEFT JOIN part_slot_allocation a ON a.id=h.allocation_id
 LEFT JOIN ast_asset_action first_action ON first_action.id=a.start_action_id
 LEFT JOIN ast_asset_action last_action ON last_action.id=a.end_action_id
 LEFT JOIN ast_ticket first_order ON first_order.id::text=first_action.after->>'order_id'
 LEFT JOIN ast_ticket last_order ON last_order.id::text=last_action.after->>'order_id'`

func (r portRepository) History(ctx context.Context, q domain.AssetQuery) (domain.AssetRows[domain.PortHistoryRow], error) {
	out := domain.AssetRows[domain.PortHistoryRow]{Page: q.Page, PageSize: q.PageSize, Items: []domain.PortHistoryRow{}}
	db := r.db.WithContext(ctx).Table(portHistorySQL)
	if q.AsOf != nil {
		// A port with no observation at this instant still existed. Restrict the
		// joined records instead of removing the socket from the result.
		snapshot := strings.Replace(portHistorySQL, "LEFT JOIN cab_port_record f ON f.termination_id=t.id",
			"LEFT JOIN LATERAL (SELECT * FROM cab_port_record WHERE termination_id=t.id AND observed_at<=? ORDER BY version DESC LIMIT 1) f ON true", 1)
		db = r.db.WithContext(ctx).Table(snapshot, *q.AsOf).Where("h.valid_from<=? AND (h.valid_until IS NULL OR h.valid_until>?)", *q.AsOf, *q.AsOf)
	}
	if term := strings.TrimSpace(q.Search); term != "" {
		key := strings.NewReplacer(":", "", "-", "", ".", "", " ", "").Replace(strings.ToUpper(term))
		db = db.Where(`strpos(lower(concat_ws(chr(31),h.device_id::text,d.asset_code,d.serial_number,h.port_id::text,h.port_name,h.slot_key,h.number,h.module_sn,
 h.part_item_id::text,item.internal_code,item.serial_number,first_order.number,last_order.number,first_order.id::text,last_order.id::text)),lower(?))>0 OR
 (?<>'' AND (strpos(h.wwpn,?)>0 OR strpos(h.mac,?)>0))`, term, key, key, key)
	}
	if err := db.Count(&out.Total).Error; err != nil {
		return out, err
	}
	err := db.Select(`h.*,d.asset_code,item.internal_code part_code,item.serial_number part_sn,first_order.id start_order_id,first_order.number start_order,last_order.id end_order_id,last_order.number end_order`).
		Order("coalesce(h.valid_until,h.valid_from) DESC,h.record_version DESC,h.id").Limit(q.PageSize).Offset((q.Page - 1) * q.PageSize).Scan(&out.Items).Error
	return out, err
}
