package repository

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/datatypes"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
	"infranexus/internal/domain"
)

type deviceLedgerRepository struct{ db *gorm.DB }

const devicePhysicalSpecSQL = "coalesce(nullif(bl.snapshot->'physical_spec', 'null'::jsonb), m.physical_spec)"

func (r *deviceLedgerRepository) Info(ctx context.Context, ids []uuid.UUID) (map[uuid.UUID]domain.DeviceLedgerInfo, error) {
	out := make(map[uuid.UUID]domain.DeviceLedgerInfo, len(ids))
	if len(ids) == 0 {
		return out, nil
	}
	var info []domain.DeviceLedgerInfo
	err := r.db.WithContext(ctx).Raw(`
 SELECT d.id device_id,manufacturer.name manufacturer_name,supplier.name supplier_name,
 coalesce(nullif(m.model_name,''),m.name) model_name,v.name configuration_name,
 m.category, m.brocade_model, `+devicePhysicalSpecSQL+` AS physical_spec,
 CASE WHEN installed.rack_id IS NULL THEN concat_ws(' / ',w.name,s.name,b.name)
      ELSE concat_ws(' / ',center.name,building.name,room.name,rack.name,
           CASE WHEN installed.height_u = 1 THEN 'U' || installed.start_unit
                ELSE 'U' || installed.start_unit || '–U' || (installed.start_unit + installed.height_u - 1) END) END AS location_path,
 installed.rack_id AS current_rack_id, installed.start_unit AS current_start_unit, installed.height_u AS mounted_height_u,
 r.id receipt_id,r.number receipt_number,
 o.id purchase_batch_id,o.number order_number,coalesce(o.contract_no,'') contract_number,bl.accepted_at
 FROM ast_device d
 LEFT JOIN org_company manufacturer ON manufacturer.id=d.manufacturer_id
 LEFT JOIN org_company supplier ON supplier.id=d.supplier_id
 LEFT JOIN ast_device_model_revision v ON v.id=d.device_model_revision_id
 LEFT JOIN ast_device_model m ON m.id=v.model_id
 LEFT JOIN ast_custody_location l ON l.id=d.current_custody_location_id
 LEFT JOIN dc_bin b ON b.id=l.bin_id LEFT JOIN dc_shelf s ON s.id=b.shelf_id
 LEFT JOIN dc_warehouse w ON w.id=coalesce(l.warehouse_id,s.warehouse_id)
 LEFT JOIN LATERAL (
     SELECT unit.rack_id, min(unit.unit) AS start_unit, count(*)::integer AS height_u
     FROM dc_rack_unit_allocation unit WHERE unit.subject_id=d.id AND unit.state='in_use' AND unit.deleted_at IS NULL
     GROUP BY unit.rack_id ORDER BY unit.rack_id LIMIT 1
 ) installed ON d.lifecycle_state='in_service'
 LEFT JOIN dc_location rack ON rack.uid=installed.rack_id
 LEFT JOIN dc_location room ON room.uid=rack.parent
 LEFT JOIN dc_location building ON building.uid=room.parent
 LEFT JOIN dc_location center ON center.uid=building.parent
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
	var ips []domain.DeviceManagementIP
	err = r.db.WithContext(ctx).Raw(`SELECT a.device_id, host('0.0.0.0'::inet + p.ip_integer) AS address, a.role
 FROM ipam_allocation a JOIN ipam_ip_address p ON p.id = a.address_id
 WHERE a.device_id IN ? AND p.allocation_state = 'in_use' AND a.role IN ('primary_management', 'backup_management')
 ORDER BY a.device_id, a.role DESC, p.ip_integer`, ids).Scan(&ips).Error
	if err != nil {
		return nil, err
	}
	for _, ip := range ips {
		v := out[ip.DeviceID]
		v.ManagementIPs = append(v.ManagementIPs, ip)
		out[ip.DeviceID] = v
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

func (r *deviceLedgerRepository) Observation(ctx context.Context, id uuid.UUID) (*domain.EquipmentObservation, error) {
	var rows []struct {
		Snapshot datatypes.JSONType[domain.EquipmentObservation]
	}
	err := r.db.WithContext(ctx).Table("ast_equipment_observation").Select("snapshot").Where("device_id = ?", id).Find(&rows).Error
	if err != nil || len(rows) == 0 {
		return nil, err
	}
	observation := rows[0].Snapshot.Data()
	return &observation, nil
}
func (r *deviceLedgerRepository) Observations(ctx context.Context, ids []uuid.UUID) (map[uuid.UUID]domain.EquipmentObservation, error) {
	out := make(map[uuid.UUID]domain.EquipmentObservation, len(ids))
	if len(ids) == 0 {
		return out, nil
	}
	var rows []struct {
		DeviceID uuid.UUID
		Snapshot datatypes.JSONType[domain.EquipmentObservation]
	}
	err := r.db.WithContext(ctx).Table("ast_equipment_observation").
		Select("device_id, snapshot").
		Where("device_id IN ?", ids).
		Find(&rows).Error
	if err != nil {
		return nil, err
	}
	for _, row := range rows {
		out[row.DeviceID] = row.Snapshot.Data()
	}
	return out, nil
}
func (r *deviceLedgerRepository) StoreObservation(ctx context.Context, id uuid.UUID, v domain.EquipmentObservation) (bool, error) {
	result := r.db.WithContext(ctx).Exec(`INSERT INTO ast_equipment_observation(device_id,observed_at,snapshot) VALUES (?,?,?)
 ON CONFLICT(device_id) DO UPDATE SET observed_at=excluded.observed_at,snapshot=excluded.snapshot
 WHERE ast_equipment_observation.observed_at < excluded.observed_at`, id, v.ObservedAt, datatypes.NewJSONType(v))
	return result.RowsAffected == 1, result.Error
}
func (r *deviceLedgerRepository) ListAlertHandlings(ctx context.Context, id uuid.UUID) ([]domain.EquipmentAlertHandling, error) {
	var rows []domain.EquipmentAlertHandling
	err := r.db.WithContext(ctx).
		Where("device_id = ?", id).
		Order("updated_at DESC, id DESC").
		Find(&rows).Error
	return rows, err
}
func (r *deviceLedgerRepository) ListAlertHandlingsByDevices(ctx context.Context, ids []uuid.UUID) (map[uuid.UUID][]domain.EquipmentAlertHandling, error) {
	out := make(map[uuid.UUID][]domain.EquipmentAlertHandling, len(ids))
	if len(ids) == 0 {
		return out, nil
	}
	var rows []domain.EquipmentAlertHandling
	err := r.db.WithContext(ctx).
		Where("device_id IN ?", ids).
		Order("updated_at DESC, id DESC").
		Find(&rows).Error
	if err != nil {
		return nil, err
	}
	for _, row := range rows {
		out[row.DeviceID] = append(out[row.DeviceID], row)
	}
	return out, nil
}
func (r *deviceLedgerRepository) UpsertAlertHandling(ctx context.Context, rec domain.EquipmentAlertHandling) (*domain.EquipmentAlertHandling, error) {
	if rec.ID == uuid.Nil {
		rec.ID = uuid.New()
	}
	err := r.db.WithContext(ctx).Clauses(clause.OnConflict{
		Columns: []clause.Column{{Name: "device_id"}, {Name: "fingerprint"}},
		DoUpdates: clause.AssignmentColumns([]string{
			"level", "subject", "message", "status", "note",
			"work_order_id", "handled_by", "handled_by_name",
			"handled_at", "updated_at", "history",
		}),
	}).Create(&rec).Error
	if err != nil {
		return nil, err
	}
	var saved domain.EquipmentAlertHandling
	err = r.db.WithContext(ctx).
		Where("device_id = ? AND fingerprint = ?", rec.DeviceID, rec.Fingerprint).
		First(&saved).Error
	if err != nil {
		return nil, err
	}
	return &saved, nil
}
func (r *deviceLedgerRepository) ActorDisplayName(ctx context.Context, actorID uuid.UUID) (string, error) {
	if actorID == uuid.Nil {
		return "", nil
	}
	var rows []struct {
		Name string
	}
	err := r.db.WithContext(ctx).Raw(
		`SELECT coalesce(nullif(nickname, ''), username) AS name FROM users WHERE id = ?`,
		actorID,
	).Scan(&rows).Error
	if err != nil || len(rows) == 0 {
		return "", err
	}
	return rows[0].Name, nil
}

func (r *deviceLedgerRepository) SAN(ctx context.Context, id uuid.UUID) (*domain.SANLedger, error) {
	var row struct {
		Snapshot datatypes.JSONType[domain.SANLedger]
	}
	result := r.db.WithContext(ctx).Table("ast_san_ledger").Select("snapshot").Where("device_id = ?", id).Find(&row)
	if result.Error != nil || result.RowsAffected == 0 {
		return nil, result.Error
	}
	v := row.Snapshot.Data()
	return &v, nil
}

func (r *deviceLedgerRepository) SaveSAN(ctx context.Context, id uuid.UUID, v domain.SANLedger) (bool, error) {
	db := r.db.WithContext(ctx)
	snapshot := datatypes.NewJSONType(v)
	var result *gorm.DB
	if v.Version == 1 {
		result = db.Exec("INSERT INTO ast_san_ledger(device_id,version,snapshot) VALUES (?,1,?) ON CONFLICT(device_id) DO NOTHING", id, snapshot)
	} else {
		result = db.Exec("UPDATE ast_san_ledger SET version=?, snapshot=? WHERE device_id=? AND version=?", v.Version, snapshot, id, v.Version-1)
	}
	return result.RowsAffected == 1, result.Error
}

// PanelSamples limits the device view to the current binding. A late replay
// must not overwrite a newer probe merely because it finished uploading later.
func (r *deviceLedgerRepository) PanelSamples(ctx context.Context, id uuid.UUID) ([]domain.PanelSample, error) {
	var rows []domain.PanelSample
	err := r.db.WithContext(ctx).Raw(`WITH binding AS (
 SELECT e.id,e.version,l.device_id FROM mon_endpoint_device l JOIN mon_endpoint e ON e.id=l.endpoint_id
 WHERE l.device_id=? AND l.is_default AND l.managed AND e.enabled
 ), evidence AS (
 SELECT t.id task_id,t.capability,s.observed_at AS at,t.state,t.address_id,t.endpoint_id
 FROM binding b JOIN mon_sample s ON s.device_id=b.device_id
 JOIN mon_poll_task t ON t.id=s.task_id AND t.endpoint_id=b.id AND t.version=b.version
 WHERE s.capability IN ('configuration','performance')
 UNION ALL
 (SELECT t.id,t.capability,t.started_at,t.state,t.address_id,t.endpoint_id
 FROM binding b JOIN mon_poll_task t ON t.device_id=b.device_id AND t.endpoint_id=b.id AND t.version=b.version
 WHERE t.capability='probe' AND t.started_at IS NOT NULL AND t.state IN ('succeeded','failed')
 ORDER BY t.started_at DESC,t.id DESC LIMIT 1)
 )
 SELECT x.task_id,x.capability,x.at,x.state,CASE WHEN count(a.id)=1 THEN min(a.priority) END priority FROM evidence x
 LEFT JOIN mon_endpoint_address a ON a.endpoint_id=x.endpoint_id AND a.ip_address_id=x.address_id AND a.valid_until IS NULL
 GROUP BY x.task_id,x.capability,x.at,x.state ORDER BY x.capability`, id).Scan(&rows).Error
	return rows, err
}

// AutomaticAttempts keeps manual requests and superseded endpoint versions
// out of the status display. Successful samples remain independently visible.
func (r *deviceLedgerRepository) AutomaticAttempts(ctx context.Context, id uuid.UUID) ([]domain.AutomaticAttempt, error) {
	var rows []domain.AutomaticAttempt
	err := r.db.WithContext(ctx).Raw(`SELECT t.capability,t.started_at,t.state,t.reason,a.priority
 FROM mon_endpoint_device l JOIN mon_endpoint e ON e.id=l.endpoint_id
 CROSS JOIN (VALUES ('probe'),('configuration'),('health'),('performance'),('alerts')) c(capability)
 CROSS JOIN LATERAL (
 SELECT capability,started_at,state,reason,address_id FROM mon_poll_task
 WHERE device_id=l.device_id AND endpoint_id=e.id AND version=e.version AND capability=c.capability
 AND actor_id IS NULL AND started_at IS NOT NULL AND state IN ('succeeded','failed','expired')
 ORDER BY started_at DESC,id DESC LIMIT 1
 ) t LEFT JOIN mon_endpoint_address a ON a.endpoint_id=e.id AND a.ip_address_id=t.address_id AND a.valid_until IS NULL
 WHERE l.device_id=? AND l.is_default AND l.managed AND e.enabled ORDER BY t.capability`, id).Scan(&rows).Error
	return rows, err
}
