package repository

import (
	"context"
	"strings"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"infranexus/internal/domain"
)

func (r portRepository) ledgerQuery(ctx context.Context) *gorm.DB {
	return r.db.WithContext(ctx).Table("cab_termination t").
		Joins("JOIN cab_device_port p ON p.id=t.device_port_id").
		Joins("LEFT JOIN cab_port_module pm ON pm.port_id=p.id AND pm.valid_until IS NULL").
		Joins("LEFT JOIN part_item optic ON optic.id=pm.part_item_id").
		Joins("JOIN ast_device d ON d.id=p.device_id").
		Joins("JOIN ast_device_model_revision v ON v.id=d.device_model_revision_id").
		Joins("JOIN ast_device_model m ON m.id=v.model_id").
		Joins("LEFT JOIN LATERAL (SELECT * FROM cab_port_record WHERE termination_id=t.id ORDER BY version DESC LIMIT 1) f ON true").
		Where("p.valid_until IS NULL")
}

const ledgerFields = `p.id port_id,p.device_id,optic.serial_number installed_module_sn,optic.id module_item_id,d.asset_code,d.serial_number,coalesce(nullif(m.model_name,''),m.name) model_name,p.part_item_id,p.slot_key,p.port_name,
 p.protocol,p.connector_type,p.speed_bps,t.id termination_id,t.channel,t.number,t.port_index,
 coalesce(f.version,0) AS version,f.wwpn,f.mac,f.module_sn,f.source,f.observed_at,f.recorded_at,f.recorded_by,
 coalesce(f.link_state,'unknown') link_state,coalesce(f.license_state,'unknown') license_state,
 coalesce(f.occupancy,'unknown') occupancy,coalesce(f.reservation,'unknown') reservation`

func (r portRepository) Ledger(ctx context.Context, q domain.AssetQuery, id uuid.UUID) (domain.AssetRows[domain.PortLedgerRow], error) {
	out := domain.AssetRows[domain.PortLedgerRow]{Page: q.Page, PageSize: q.PageSize, Items: []domain.PortLedgerRow{}}
	db := r.ledgerQuery(ctx)
	if id != uuid.Nil {
		db = db.Where("p.id=?", id)
	}
	if term := strings.TrimSpace(q.Search); term != "" {
		key := strings.NewReplacer(":", "", "-", "", ".", "", " ", "").Replace(strings.ToUpper(term))
		db = db.Where(`strpos(lower(concat_ws(chr(31),d.asset_code,d.serial_number,m.model_name,m.name,p.port_name,p.slot_key,p.id::text,
   t.number,t.id::text,f.module_sn,optic.serial_number,d.id::text)),lower(?))>0 OR
   (? <> '' AND (strpos(f.wwpn,?)>0 OR strpos(f.mac,?)>0))`, term, key, key, key)
	}
	if err := db.Count(&out.Total).Error; err != nil {
		return out, err
	}
	err := db.Select(ledgerFields).Order("p.id,t.channel").Offset((q.Page - 1) * q.PageSize).Limit(q.PageSize).Scan(&out.Items).Error
	return out, err
}

func (r portRepository) LockRecords(ctx context.Context, ids []uuid.UUID) ([]domain.PortLedgerRow, error) {
	// Fetch the latest records in a new statement after waiting for concurrent imports.
	var locked []uuid.UUID
	if err := r.db.WithContext(ctx).Raw(`SELECT p.id FROM cab_device_port p JOIN cab_termination t ON t.device_port_id=p.id
 WHERE t.id IN ? ORDER BY p.id FOR UPDATE OF p`, ids).Scan(&locked).Error; err != nil {
		return nil, err
	}
	var rows []domain.PortLedgerRow
	err := r.ledgerQuery(ctx).Select(ledgerFields).Where("t.id IN ?", ids).Scan(&rows).Error
	return rows, err
}

func (r portRepository) AppendRecords(ctx context.Context, rows []domain.PortRecord) error {
	return r.db.WithContext(ctx).CreateInBatches(&rows, 100).Error
}
