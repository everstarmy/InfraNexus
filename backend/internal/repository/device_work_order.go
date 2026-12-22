package repository

import (
	"context"
	"encoding/binary"
	"net/netip"
	"time"

	"github.com/google/uuid"
	"gorm.io/datatypes"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"infranexus/internal/domain"
)

func formatIPInt(ip int64) string {
	var b [4]byte
	binary.BigEndian.PutUint32(b[:], uint32(ip))
	return netip.AddrFrom4(b).String()
}

type workPartScan struct {
	ID                  uuid.UUID                            `gorm:"column:id"`
	InternalCode        string                               `gorm:"column:internal_code"`
	SerialNumber        *string                              `gorm:"column:serial_number"`
	PartModelRevisionID uuid.UUID                            `gorm:"column:part_model_revision_id"`
	ModelName           string                               `gorm:"column:model_name"`
	ManufacturerName    string                               `gorm:"column:manufacturer_name"`
	Kind                string                               `gorm:"column:kind"`
	Spec                datatypes.JSONType[domain.AssetSpec] `gorm:"column:spec"`
	Placement           string                               `gorm:"column:placement"`
	DeviceID            *uuid.UUID                           `gorm:"column:device_id"`
	SlotKey             *string                              `gorm:"column:slot_key"`
	CustodyPath         string                               `gorm:"column:custody_path"`
	ClaimedByOrderID    *uuid.UUID                           `gorm:"column:claimed_by_order_id"`
}

func (s workPartScan) toOption() domain.WorkPartOption {
	return domain.WorkPartOption{
		ID:                  s.ID,
		InternalCode:        s.InternalCode,
		SerialNumber:        s.SerialNumber,
		PartModelRevisionID: s.PartModelRevisionID,
		ModelName:           s.ModelName,
		ManufacturerName:    s.ManufacturerName,
		Kind:                s.Kind,
		Spec:                s.Spec.Data(),
		Placement:           s.Placement,
		DeviceID:            s.DeviceID,
		SlotKey:             s.SlotKey,
		CustodyPath:         s.CustodyPath,
		ClaimedByOrderID:    s.ClaimedByOrderID,
	}
}

func workPartQuery(db *gorm.DB) *gorm.DB {
	return db.Table("part_item p").
		Joins("JOIN part_model_revision v ON v.id = p.part_model_revision_id").
		Joins("JOIN part_model m ON m.id = v.model_id").
		Joins("LEFT JOIN org_company mfr ON mfr.id = m.manufacturer_id").
		Joins("JOIN part_current_placement place ON place.part_item_id = p.id").
		Joins("LEFT JOIN part_slot_allocation alloc ON alloc.id = place.allocation_id AND alloc.ended_recorded_at IS NULL").
		Joins("LEFT JOIN ast_custody_location l ON l.id = place.custody_location_id").
		Joins("LEFT JOIN dc_bin b ON b.id = l.bin_id").
		Joins("LEFT JOIN dc_shelf sh ON sh.id = b.shelf_id").
		Joins("LEFT JOIN dc_warehouse w ON w.id = coalesce(l.warehouse_id, sh.warehouse_id)").
		Joins("LEFT JOIN ast_ticket_part_claim cl ON cl.part_id = p.id").
		Select(`p.id, p.internal_code, p.serial_number, p.part_model_revision_id,
			coalesce(nullif(m.model_name,''), m.name) AS model_name,
			coalesce(mfr.name, '') AS manufacturer_name,
			m.kind, v.spec, place.kind AS placement,
			alloc.device_id, alloc.slot_key,
			concat_ws(' / ', w.name, sh.name, b.name) AS custody_path,
			cl.order_id AS claimed_by_order_id`)
}

func (r *mountRepository) WorkPartCatalog(ctx context.Context, deviceID uuid.UUID) (*domain.WorkPartCatalog, error) {
	db := r.DB(ctx)
	type devModelRow struct {
		Warranty      domain.WarrantyTerms `gorm:"embedded;embeddedPrefix:warranty_"`
		DeviceModelID uuid.UUID            `gorm:"column:device_model_id"`
	}
	var devModel devModelRow
	if err := db.Table("ast_device d").
		Joins("JOIN ast_device_model_revision rev ON rev.id = d.device_model_revision_id").
		Select("rev.model_id AS device_model_id, d.warranty_contract_no, d.warranty_sla, d.warranty_start_date, d.warranty_end_date, d.warranty_months, d.warranty_provider").
		Where("d.id = ?", deviceID).
		Scan(&devModel).Error; err != nil {
		return nil, err
	}
	if devModel.DeviceModelID == uuid.Nil {
		return nil, domain.ErrManagedNotFound
	}

	var installedRows []workPartScan
	if err := workPartQuery(db).
		Where("cl.id IS NULL AND place.kind = 'installed' AND alloc.device_id = ?", deviceID).
		Order("m.kind ASC, model_name ASC, p.internal_code ASC, p.id ASC").
		Scan(&installedRows).Error; err != nil {
		return nil, err
	}
	installed := make([]domain.WorkPartOption, 0, len(installedRows))
	for _, row := range installedRows {
		installed = append(installed, row.toOption())
	}

	type compatModelScan struct {
		PartModelRevisionID uuid.UUID                            `gorm:"column:part_model_revision_id"`
		ModelName           string                               `gorm:"column:model_name"`
		ManufacturerName    string                               `gorm:"column:manufacturer_name"`
		Kind                string                               `gorm:"column:kind"`
		Spec                datatypes.JSONType[domain.AssetSpec] `gorm:"column:spec"`
	}
	var compatRows []compatModelScan
	if err := db.Table("part_compatibility pc").
		Joins("JOIN part_model_revision v ON v.id = pc.part_model_revision_id AND v.state = 'published'").
		Joins("JOIN part_model m ON m.id = v.model_id AND m.status = 1 AND m.deleted_at IS NULL").
		Joins("JOIN org_company mfr ON mfr.id = m.manufacturer_id AND mfr.status = 1 AND mfr.deleted_at IS NULL").
		Select(`v.id AS part_model_revision_id,
			coalesce(nullif(m.model_name,''), m.name) AS model_name,
			coalesce(mfr.name, '') AS manufacturer_name,
			m.kind, v.spec`).
		Where("pc.device_model_id = ? AND pc.status = 'confirmed'", devModel.DeviceModelID).
		Order("m.kind ASC, model_name ASC, v.id ASC").
		Scan(&compatRows).Error; err != nil {
		return nil, err
	}

	revIDs := make([]uuid.UUID, 0, len(compatRows))
	for _, row := range compatRows {
		revIDs = append(revIDs, row.PartModelRevisionID)
	}

	stockByRev := make(map[uuid.UUID][]domain.WorkPartOption, len(revIDs))
	if len(revIDs) > 0 {
		var stockRows []workPartScan
		if err := workPartQuery(db).
			Where("cl.id IS NULL AND place.kind = 'stored' AND place.custody_location_id IS NOT NULL AND p.part_model_revision_id IN ?", revIDs).
			Order("p.part_model_revision_id ASC, p.internal_code ASC, p.id ASC").
			Scan(&stockRows).Error; err != nil {
			return nil, err
		}
		for _, row := range stockRows {
			stockByRev[row.PartModelRevisionID] = append(stockByRev[row.PartModelRevisionID], row.toOption())
		}
	}

	models := make([]domain.CompatiblePartModelOption, 0, len(compatRows))
	for _, row := range compatRows {
		parts := stockByRev[row.PartModelRevisionID]
		if parts == nil {
			parts = []domain.WorkPartOption{}
		}
		models = append(models, domain.CompatiblePartModelOption{
			PartModelRevisionID: row.PartModelRevisionID,
			ModelName:           row.ModelName,
			ManufacturerName:    row.ManufacturerName,
			Kind:                row.Kind,
			Spec:                row.Spec.Data(),
			AvailableStock:      len(parts),
			StockParts:          parts,
		})
	}

	return &domain.WorkPartCatalog{
		Warranty:         devModel.Warranty,
		DeviceID:         deviceID,
		InstalledParts:   installed,
		CompatibleModels: models,
	}, nil
}

func (r *mountRepository) WorkParts(ctx context.Context, q domain.ManagedQuery, deviceID *uuid.UUID) ([]domain.WorkPartOption, int64, error) {
	db := workPartQuery(r.DB(ctx)).Where("cl.id IS NULL")
	if deviceID != nil && *deviceID != uuid.Nil {
		db = db.Where("place.kind = 'installed' AND alloc.device_id = ?", *deviceID)
	} else {
		db = db.Where("place.kind = 'stored'")
	}
	if q.Search != "" {
		pattern := containsPattern(q.Search)
		db = db.Where(`(LOWER(p.internal_code) LIKE LOWER(?) ESCAPE '\' OR LOWER(coalesce(p.serial_number,'')) LIKE LOWER(?) ESCAPE '\' OR LOWER(coalesce(nullif(m.model_name,''), m.name)) LIKE LOWER(?) ESCAPE '\')`,
			pattern, pattern, pattern)
	}
	rows, total, err := managedPage[workPartScan](db, q, "m.kind ASC, p.internal_code ASC, p.id ASC")
	if err != nil {
		return nil, 0, err
	}
	out := make([]domain.WorkPartOption, 0, len(rows))
	for _, row := range rows {
		out = append(out, row.toOption())
	}
	return out, total, nil
}

func (r *mountRepository) PartsByIDs(ctx context.Context, ids []uuid.UUID) (map[uuid.UUID]domain.WorkPartOption, error) {
	out := make(map[uuid.UUID]domain.WorkPartOption, len(ids))
	if len(ids) == 0 {
		return out, nil
	}
	var rows []workPartScan
	if err := workPartQuery(r.DB(ctx)).Where("p.id IN ?", ids).Scan(&rows).Error; err != nil {
		return nil, err
	}
	for _, row := range rows {
		out[row.ID] = row.toOption()
	}
	return out, nil
}

func (r *mountRepository) PartClaimsByParts(ctx context.Context, partIDs []uuid.UUID) (map[uuid.UUID]domain.WorkPartClaim, error) {
	out := make(map[uuid.UUID]domain.WorkPartClaim, len(partIDs))
	if len(partIDs) == 0 {
		return out, nil
	}
	var rows []domain.WorkPartClaim
	if err := r.DB(ctx).Where("part_id IN ?", partIDs).Find(&rows).Error; err != nil {
		return nil, err
	}
	for _, row := range rows {
		out[row.PartID] = row
	}
	return out, nil
}

func (r *mountRepository) ClaimPart(ctx context.Context, claim *domain.WorkPartClaim) error {
	if claim.ID == uuid.Nil {
		claim.ID = nextWorkID()
	}
	return r.DB(ctx).Create(claim).Error
}

func (r *mountRepository) ReleaseTaskPartClaims(ctx context.Context, orderID, taskID uuid.UUID) error {
	return r.DB(ctx).Where("order_id = ? AND task_id = ?", orderID, taskID).Delete(&domain.WorkPartClaim{}).Error
}

func (r *mountRepository) ReleaseOrderPartClaims(ctx context.Context, orderID uuid.UUID) error {
	return r.DB(ctx).Where("order_id = ?", orderID).Delete(&domain.WorkPartClaim{}).Error
}

func (r *mountRepository) OrderIPAllocations(ctx context.Context, orderID uuid.UUID) ([]domain.MountIPAllocation, error) {
	rows := make([]domain.MountIPAllocation, 0)
	err := r.DB(ctx).Where("order_id = ?", orderID).Find(&rows).Error
	return rows, err
}

func (r *mountRepository) DeviceIPsByDevices(ctx context.Context, deviceIDs []uuid.UUID) (map[uuid.UUID][]domain.WorkDeviceIP, error) {
	out := make(map[uuid.UUID][]domain.WorkDeviceIP, len(deviceIDs))
	if len(deviceIDs) == 0 {
		return out, nil
	}
	type ipRow struct {
		AllocationID   uuid.UUID  `gorm:"column:allocation_id"`
		OrderID        uuid.UUID  `gorm:"column:order_id"`
		TaskID         uuid.UUID  `gorm:"column:task_id"`
		AddressID      uuid.UUID  `gorm:"column:address_id"`
		DeviceID       uuid.UUID  `gorm:"column:device_id"`
		SubnetID       uuid.UUID  `gorm:"column:subnet_id"`
		NetworkScopeID uuid.UUID  `gorm:"column:network_scope_id"`
		SecurityZoneID *uuid.UUID `gorm:"column:security_zone_id"`
		IPInteger      int64      `gorm:"column:ip_integer"`
		CIDR           string     `gorm:"column:cidr"`
		VLANID         *int       `gorm:"column:vlan_id"`
		UsageType      string     `gorm:"column:usage_type"`
		Role           string     `gorm:"column:role"`
		Port           string     `gorm:"column:port"`
	}
	var rows []ipRow
	if err := r.DB(ctx).Table("ipam_allocation a").
		Joins("JOIN ipam_ip_address p ON p.id = a.address_id").
		Joins("JOIN ipam_subnet s ON s.id = p.subnet_id").
		Select(`a.id AS allocation_id, a.order_id, a.task_id, a.address_id, a.device_id,
			p.subnet_id, p.network_scope_id, s.security_zone_id, p.ip_integer,
			s.cidr::text AS cidr, s.vlan_id, s.usage_type, a.role, a.port`).
		Where("a.device_id IN ? AND p.allocation_state = 'in_use'", deviceIDs).
		Order("a.device_id ASC, a.role ASC, p.ip_integer ASC").
		Scan(&rows).Error; err != nil {
		return nil, err
	}
	for _, row := range rows {
		out[row.DeviceID] = append(out[row.DeviceID], domain.WorkDeviceIP{
			AllocationID: row.AllocationID, OrderID: row.OrderID, TaskID: row.TaskID,
			AddressID: row.AddressID, SubnetID: row.SubnetID, NetworkScopeID: row.NetworkScopeID,
			SecurityZoneID: row.SecurityZoneID, IPInteger: row.IPInteger, Address: formatIPInt(row.IPInteger),
			CIDR: row.CIDR, VLANID: row.VLANID, UsageType: row.UsageType, Role: row.Role, Port: row.Port,
		})
	}
	return out, nil
}

func (r *mountRepository) UpsertAndReserveIPAddress(ctx context.Context, addr *domain.IPAddress, alloc *domain.MountIPAllocation) error {
	db := r.DB(ctx)
	now := time.Now().UTC()
	if addr.ID == uuid.Nil {
		addr.ID = nextWorkID()
	}
	if addr.Version <= 0 {
		addr.Version = 1
	}
	candidate := domain.IPAddress{
		BaseEntity: domain.BaseEntity{
			ID: addr.ID, CreatedAt: now, UpdatedAt: now,
		},
		SubnetID:         addr.SubnetID,
		NetworkScopeID:   addr.NetworkScopeID,
		IPInteger:        addr.IPInteger,
		AllocationState:  "free",
		ManuallyReserved: false,
		Version:          1,
	}
	if err := db.Clauses(clause.OnConflict{
		Columns:   []clause.Column{{Name: "network_scope_id"}, {Name: "ip_integer"}},
		DoNothing: true,
	}).Create(&candidate).Error; err != nil {
		return err
	}
	var current domain.IPAddress
	if err := db.Where("network_scope_id = ? AND ip_integer = ?", addr.NetworkScopeID, addr.IPInteger).
		First(&current).Error; err != nil {
		return err
	}
	if current.SubnetID != addr.SubnetID || current.AllocationState != "free" || current.ManuallyReserved {
		return gorm.ErrDuplicatedKey
	}
	res := db.Model(&domain.IPAddress{}).
		Where("id = ? AND version = ? AND allocation_state = ? AND manually_reserved = false", current.ID, current.Version, "free").
		Updates(map[string]any{
			"allocation_state": "reserved",
			"version":          gorm.Expr("version + 1"),
			"updated_at":       now,
		})
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected != 1 {
		return gorm.ErrDuplicatedKey
	}
	addr.ID = current.ID
	addr.Version = current.Version + 1
	addr.AllocationState = "reserved"

	if alloc.ID == uuid.Nil {
		alloc.ID = nextWorkID()
	}
	alloc.AddressID = current.ID
	alloc.CreatedAt = now
	alloc.UpdatedAt = now
	return db.Create(alloc).Error
}

func (r *mountRepository) ReleaseTaskIPAllocations(ctx context.Context, orderID, taskID uuid.UUID) ([]domain.MountIPAllocation, error) {
	db := r.DB(ctx)
	var rows []domain.MountIPAllocation
	if err := db.Table("ipam_allocation a").
		Joins("JOIN ipam_ip_address p ON p.id = a.address_id").
		Where("a.order_id = ? AND a.task_id = ? AND p.allocation_state = 'reserved'", orderID, taskID).
		Select("a.*").Find(&rows).Error; err != nil {
		return nil, err
	}
	return rows, r.freeIPAllocationRows(db, rows, "reserved")
}

func (r *mountRepository) ReleaseOrderIPAllocations(ctx context.Context, orderID uuid.UUID) ([]domain.MountIPAllocation, error) {
	db := r.DB(ctx)
	var rows []domain.MountIPAllocation
	if err := db.Table("ipam_allocation a").
		Joins("JOIN ipam_ip_address p ON p.id = a.address_id").
		Where("a.order_id = ? AND p.allocation_state = 'reserved'", orderID).
		Select("a.*").Find(&rows).Error; err != nil {
		return nil, err
	}
	return rows, r.freeIPAllocationRows(db, rows, "reserved")
}

func (r *mountRepository) ReleaseIPAllocationsByIDs(ctx context.Context, addressIDs []uuid.UUID, now time.Time) ([]domain.MountIPAllocation, error) {
	if len(addressIDs) == 0 {
		return nil, nil
	}
	db := r.DB(ctx)
	var rows []domain.MountIPAllocation
	if err := db.Table("ipam_allocation a").
		Joins("JOIN ipam_ip_address p ON p.id = a.address_id").
		Where("a.address_id IN ? AND p.allocation_state = 'in_use'", addressIDs).
		Select("a.*").Find(&rows).Error; err != nil {
		return nil, err
	}
	return rows, r.freeIPAllocationRows(db, rows, "in_use")
}

func (r *mountRepository) freeIPAllocationRows(db *gorm.DB, rows []domain.MountIPAllocation, fromState string) error {
	if len(rows) == 0 {
		return nil
	}
	addrIDs := make([]uuid.UUID, 0, len(rows))
	allocIDs := make([]uuid.UUID, 0, len(rows))
	for _, row := range rows {
		addrIDs = append(addrIDs, row.AddressID)
		allocIDs = append(allocIDs, row.ID)
	}
	res := db.Model(&domain.IPAddress{}).
		Where("id IN ? AND allocation_state = ?", addrIDs, fromState).
		Updates(map[string]any{
			"allocation_state": "free",
			"version":          gorm.Expr("version + 1"),
			"updated_at":       time.Now().UTC(),
		})
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected != int64(len(addrIDs)) {
		return domain.ErrEditRevisionConflict
	}
	// Retire bindings in the same transaction as IPAM release. Reuse of
	// the address must never reactivate an earlier credential association.
	if fromState == "in_use" {
		if err := db.Exec(`WITH retired AS (
 UPDATE mon_endpoint_address SET valid_until=GREATEST(clock_timestamp(),valid_from+interval '1 microsecond')
 WHERE ip_address_id IN ? AND valid_until IS NULL RETURNING endpoint_id
 ) UPDATE mon_endpoint SET version=version+1 WHERE id IN (SELECT endpoint_id FROM retired)`, addrIDs).Error; err != nil {
			return err
		}
	}
	return db.Where("id IN ?", allocIDs).Delete(&domain.MountIPAllocation{}).Error
}

func (r *mountRepository) PromoteTaskIPAllocations(ctx context.Context, orderID, taskID uuid.UUID, now time.Time) ([]domain.MountIPAllocation, error) {
	db := r.DB(ctx)
	var rows []domain.MountIPAllocation
	if err := db.Table("ipam_allocation a").
		Joins("JOIN ipam_ip_address p ON p.id = a.address_id").
		Where("a.order_id = ? AND a.task_id = ? AND p.allocation_state = 'reserved'", orderID, taskID).
		Select("a.*").Find(&rows).Error; err != nil {
		return nil, err
	}
	if len(rows) == 0 {
		return rows, nil
	}
	addrIDs := make([]uuid.UUID, 0, len(rows))
	for _, row := range rows {
		addrIDs = append(addrIDs, row.AddressID)
	}
	var openConflicts int64
	if err := db.Table("ipam_conflict").
		Where("address_id IN ? AND resolved_at IS NULL AND deleted_at IS NULL", addrIDs).
		Count(&openConflicts).Error; err != nil {
		return nil, err
	}
	if openConflicts > 0 {
		return nil, gorm.ErrDuplicatedKey
	}
	res := db.Model(&domain.IPAddress{}).
		Where("id IN ? AND allocation_state = ?", addrIDs, "reserved").
		Updates(map[string]any{
			"allocation_state": "in_use",
			"version":          gorm.Expr("version + 1"),
			"updated_at":       now,
		})
	if res.Error != nil {
		return nil, res.Error
	}
	if res.RowsAffected != int64(len(addrIDs)) {
		return nil, domain.ErrEditRevisionConflict
	}
	return rows, nil
}
