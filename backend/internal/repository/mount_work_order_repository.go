package repository

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"infranexus/internal/domain"
)

type mountRepository struct {
	*BaseRepository[domain.MountOrder, uuid.UUID]
}

func NewMountRepository(db *gorm.DB) domain.MountRepository {
	return &mountRepository{NewBaseRepository[domain.MountOrder, uuid.UUID](db)}
}

func (r *mountRepository) orders(ctx context.Context) *gorm.DB {
	return r.DB(ctx).Table("ast_ticket").
		Joins("LEFT JOIN users u ON u.id = ast_ticket.applicant_id")
}

func (r *mountRepository) List(ctx context.Context, state string, q domain.ManagedQuery) ([]domain.MountOrderSummary, int64, error) {
	db := r.orders(ctx)
	if state != "" {
		db = db.Where("ast_ticket.state = ?", state)
	}
	if q.Search != "" {
		db = db.Where("strpos(lower(ast_ticket.number || ' ' || ast_ticket.title), lower(?)) > 0", q.Search)
	}
	return managedPage[domain.MountOrderSummary](db.Select(`
		ast_ticket.id, ast_ticket.version, ast_ticket.created_at, ast_ticket.updated_at,
		ast_ticket.number, ast_ticket.title, ast_ticket.notes, ast_ticket.kind, ast_ticket.state, ast_ticket.item_count,
		ast_ticket.applicant_id, ast_ticket.reservation_expires_at, ast_ticket.started_at, ast_ticket.completed_at,
		coalesce(nullif(u.nickname, ''), u.username, '') AS applicant_name
	`), q, "ast_ticket.created_at DESC, ast_ticket.id DESC")
}

func (r *mountRepository) Order(ctx context.Context, id uuid.UUID) (domain.MountOrder, error) {
	var out domain.MountOrder
	err := r.orders(ctx).Select("ast_ticket.*, coalesce(nullif(u.nickname, ''), u.username, '') AS applicant_name").
		Where("ast_ticket.id = ?", id).Take(&out).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		err = domain.ErrManagedNotFound
	}
	return out, err
}

func (r *mountRepository) Save(ctx context.Context, order *domain.MountOrder) error {
	result := r.DB(ctx).Model(&domain.MountOrder{}).Where("id = ? AND version = ?", order.ID, order.Version-1).
		Select("version", "title", "notes", "state", "item_count", "plan", "change_options", "reservation_expires_at", "started_at", "completed_at", "updated_at").Updates(order)
	return expectMountRows(result, 1)
}

func (r *mountRepository) Devices(ctx context.Context, ids []uuid.UUID, q domain.ManagedQuery) ([]domain.MountDeviceOption, int64, error) {
	db := r.DB(ctx).Table("ast_device d").
		Joins("JOIN ast_device_model_revision v ON v.id = d.device_model_revision_id").
		Joins("JOIN ast_device_model m ON m.id = v.model_id").
		Joins("LEFT JOIN ast_receipt_baseline bl ON bl.device_id = d.id").
		Joins("LEFT JOIN ast_custody_location l ON l.id = d.current_custody_location_id").
		Joins("LEFT JOIN dc_bin b ON b.id = l.bin_id").
		Joins("LEFT JOIN dc_shelf s ON s.id = b.shelf_id").
		Joins("LEFT JOIN dc_warehouse w ON w.id = coalesce(l.warehouse_id, s.warehouse_id)").
		Select(`d.id AS device_id, d.asset_code, d.serial_number, coalesce(nullif(m.model_name, ''), m.name) AS model_name,
			concat_ws(' / ', w.name, s.name, b.name) AS location_path, d.current_custody_location_id AS custody_id,
			coalesce((` + devicePhysicalSpecSQL + `)->>'mounting_type','') AS mounting_type,
			coalesce(((` + devicePhysicalSpecSQL + `)->>'height_u')::integer,0) AS height_u, d.lifecycle_state`)
	if len(ids) != 0 {
		out := make([]domain.MountDeviceOption, 0, len(ids))
		err := db.Where("d.id IN ?", ids).Find(&out).Error
		return out, int64(len(out)), err
	}
	db = db.Where("d.lifecycle_state = ? AND d.current_custody_location_id IS NOT NULL AND ("+devicePhysicalSpecSQL+")->>'mounting_type' = 'rack' AND (("+devicePhysicalSpecSQL+")->>'height_u')::integer BETWEEN 1 AND 100", domain.DeviceInStock)
	if q.Search != "" {
		db = db.Where("strpos(lower(concat_ws(' ',d.asset_code,d.serial_number,m.model_name,m.name,w.name)), lower(?)) > 0", q.Search)
	}
	return managedPage[domain.MountDeviceOption](db, q, "d.asset_code, d.id")
}

const mountRackPath = "concat_ws(' / ', center.name, building.name, room.name, rack.name)"

func (r *mountRepository) Racks(ctx context.Context, ids []uuid.UUID, q domain.ManagedQuery) ([]domain.MountRackOption, int64, error) {
	db := r.DB(ctx).Table("dc_location rack").
		Joins("JOIN dc_location room ON room.uid = rack.parent AND room.status = 1 AND room.deleted_at IS NULL").
		Joins("JOIN dc_location building ON building.uid = room.parent AND building.status = 1 AND building.deleted_at IS NULL").
		Joins("JOIN dc_location center ON center.uid = building.parent AND center.status = 1 AND center.deleted_at IS NULL").
		Joins("LEFT JOIN dc_rack_security_zone zone ON zone.rack_id = rack.uid").
		Where("rack.type = 'rack' AND rack.status = 1 AND rack.deleted_at IS NULL").
		Select("rack.uid AS id, " + mountRackPath + " AS path, (rack.ext->>'height_u')::integer AS height_u, zone.security_zone_id")
	if len(ids) != 0 {
		out := make([]domain.MountRackOption, 0, len(ids))
		err := db.Where("rack.uid IN ?", ids).Find(&out).Error
		return out, int64(len(out)), err
	}
	if q.Search != "" {
		db = db.Where("strpos(lower("+mountRackPath+"), lower(?)) > 0", q.Search)
	}
	return managedPage[domain.MountRackOption](db, q, "center.name, building.name, room.name, rack.name, rack.uid")
}

func (r *mountRepository) Subnets(ctx context.Context, ids []uuid.UUID, q domain.ManagedQuery) ([]domain.Subnet, int64, error) {
	// GORM qualifies the model columns for joins and uses COUNT(*) for pagination.
	db := r.DB(ctx).Model(&domain.Subnet{}).
		Joins("JOIN ipam_network_scope scope ON scope.id = ipam_subnet.network_scope_id AND scope.status = 1 AND scope.deleted_at IS NULL").
		Joins("JOIN ipam_security_zone zone ON zone.id = ipam_subnet.security_zone_id AND zone.status = 1 AND zone.deleted_at IS NULL").
		Where("ipam_subnet.status = 1 AND ipam_subnet.is_allocatable AND ipam_subnet.usage_type <> 'vip'")
	if len(ids) != 0 {
		out := make([]domain.Subnet, 0, len(ids))
		err := db.Where("ipam_subnet.id IN ?", ids).Find(&out).Error
		return out, int64(len(out)), err
	}
	if q.SecurityZoneID != nil {
		db = db.Where("ipam_subnet.security_zone_id = ?", *q.SecurityZoneID)
	}
	if q.Search != "" {
		db = db.Where("strpos(lower(ipam_subnet.name || ' ' || ipam_subnet.cidr::text), lower(?)) > 0", q.Search)
	}
	return managedPage[domain.Subnet](db, q, "ipam_subnet.name, ipam_subnet.id")
}

func (r *mountRepository) LockTopology(ctx context.Context) error {
	return lockLocationTopology(r.DB(ctx))
}

func (r *mountRepository) Owned(ctx context.Context, order uuid.UUID) (domain.MountAllocationSet, error) {
	db := r.DB(ctx)
	var out domain.MountAllocationSet
	if err := db.Where("order_id = ?", order).Find(&out.Claims).Error; err != nil {
		return out, err
	}
	if err := db.Where("order_id = ?", order).Find(&out.Units).Error; err != nil {
		return out, err
	}
	err := db.Model(&domain.MountIPAllocation{}).
		Select("ipam_allocation.*, a.subnet_id, a.network_scope_id, a.ip_integer, s.cidr, s.vlan_id, s.usage_type").
		Joins("JOIN ipam_ip_address a ON a.id = ipam_allocation.address_id").
		Joins("JOIN ipam_subnet s ON s.id = a.subnet_id").
		Where("ipam_allocation.order_id = ?", order).Find(&out.IPs).Error
	return out, err
}

func writeMountRows[T any](db *gorm.DB, items []T) error {
	if len(items) == 0 {
		return nil
	}
	return db.CreateInBatches(&items, 250).Error
}

func expectMountRows(result *gorm.DB, count int) error {
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != int64(count) {
		return domain.ErrEditRevisionConflict
	}
	return nil
}

func mountClaimDevices(claims []domain.MountClaim) []uuid.UUID {
	ids := make([]uuid.UUID, len(claims))
	for i, claim := range claims {
		ids[i] = claim.DeviceID
	}
	return ids
}

func (r *mountRepository) Reserve(ctx context.Context, resources domain.MountAllocationSet) error {
	db := r.DB(ctx)
	if err := writeMountRows(db, resources.Claims); err != nil {
		return err
	}
	if err := writeMountRows(db, resources.Units); err != nil {
		return err
	}
	if err := writeMountRows(db, resources.IPs); err != nil {
		return err
	}
	result := db.Model(&domain.AssetDevice{}).
		Where("id IN ? AND lifecycle_state = ? AND current_custody_location_id IS NOT NULL", mountClaimDevices(resources.Claims), domain.DeviceInStock).
		Updates(map[string]any{"lifecycle_state": domain.DevicePreMount, "version": gorm.Expr("version + 1")})
	return expectMountRows(result, len(resources.Claims))
}

func (r *mountRepository) Finish(ctx context.Context, order uuid.UUID, resources domain.MountAllocationSet, accepted bool) error {
	db := r.DB(ctx)
	units := db.Model(&domain.RackUnitAllocation{}).Where("order_id = ? AND state = 'reserved'", order)
	fields := map[string]any{"version": gorm.Expr("version + 1"), "lifecycle_state": domain.DeviceInStock}
	if accepted {
		if err := expectMountRows(units.Update("state", "in_use"), len(resources.Units)); err != nil {
			return err
		}
		fields["lifecycle_state"] = domain.DeviceInService
		fields["current_custody_location_id"] = nil
	} else {
		if err := expectMountRows(units.Unscoped().Delete(&domain.RackUnitAllocation{}), len(resources.Units)); err != nil {
			return err
		}
		result := db.Where("order_id = ?", order).Delete(&domain.MountIPAllocation{})
		if err := expectMountRows(result, len(resources.IPs)); err != nil {
			return err
		}
	}
	result := db.Model(&domain.AssetDevice{}).
		Where("id IN ? AND lifecycle_state = ?", mountClaimDevices(resources.Claims), domain.DevicePreMount).
		Updates(fields)
	if err := expectMountRows(result, len(resources.Claims)); err != nil {
		return err
	}
	return expectMountRows(db.Where("order_id = ?", order).Delete(&domain.MountClaim{}), len(resources.Claims))
}

func (r *mountRepository) SetIPStates(ctx context.Context, ids []uuid.UUID, from, to string) error {
	if len(ids) == 0 {
		return nil
	}
	q := r.DB(ctx).Model(&domain.IPAddress{}).Where("id IN ? AND allocation_state = ? AND NOT manually_reserved", ids, from)
	return expectMountRows(q.Updates(map[string]any{"allocation_state": to, "version": gorm.Expr("version + 1")}), len(ids))
}

func (r *mountRepository) AddAction(ctx context.Context, action *domain.MountEvent) error {
	return r.DB(ctx).Create(action).Error
}

func (r *mountRepository) AddFacts(ctx context.Context, facts []domain.MountFact) error {
	return writeMountRows(r.DB(ctx), facts)
}

func (r *mountRepository) AddResourceEvents(ctx context.Context, positions []domain.MountPositionEvent, addresses []domain.MountIPEvent, outbox []domain.MountOutbox) error {
	db := r.DB(ctx)
	if err := writeMountRows(db, positions); err != nil {
		return err
	}
	if err := writeMountRows(db, addresses); err != nil {
		return err
	}
	return writeMountRows(db, outbox)
}

func (r *mountRepository) History(ctx context.Context, id uuid.UUID, q domain.ManagedQuery) ([]domain.MountEvent, int64, error) {
	db := r.DB(ctx).Table("ast_ticket_action a").Joins("LEFT JOIN users u ON u.id = a.actor_id").
		Where("a.order_id = ?", id).Select("a.*, coalesce(nullif(u.nickname, ''), u.username, '') AS actor_name")
	return managedPage[domain.MountEvent](db, q, "a.version DESC")
}

func (r *mountRepository) Facts(ctx context.Context, id uuid.UUID, q domain.ManagedQuery) ([]domain.MountFact, int64, error) {
	db := r.DB(ctx).Model(&domain.MountFact{}).Where("order_id = ?", id)
	return managedPage[domain.MountFact](db, q, "order_version DESC, id DESC")
}

func (r *mountRepository) LatestFacts(ctx context.Context, id uuid.UUID, version int64) ([]domain.MountFact, error) {
	out := make([]domain.MountFact, 0)
	err := r.DB(ctx).Model(&domain.MountFact{}).Select("DISTINCT ON (device_id) ast_execution_fact.*").
		Where("order_id = ? AND order_version <= ?", id, version).Order("device_id, order_version DESC").Find(&out).Error
	return out, err
}

func (r *mountRepository) Positions(ctx context.Context, device uuid.UUID, q domain.ManagedQuery) ([]domain.MountPositionEvent, int64, error) {
	db := r.DB(ctx).Model(&domain.MountPositionEvent{}).Where("device_id = ?", device)
	return managedPage[domain.MountPositionEvent](db, q, "effective_at DESC, id DESC")
}

func (r *mountRepository) IPHistory(ctx context.Context, device uuid.UUID, q domain.ManagedQuery) ([]domain.MountIPEvent, int64, error) {
	db := r.DB(ctx).Model(&domain.MountIPEvent{}).Where("device_id = ?", device)
	return managedPage[domain.MountIPEvent](db, q, "effective_at DESC, id DESC")
}

func (r *mountRepository) Expired(ctx context.Context, at time.Time) ([]uuid.UUID, error) {
	ids := make([]uuid.UUID, 0)
	err := r.DB(ctx).Model(&domain.MountOrder{}).
		Where("state = ? AND reservation_expires_at <= ?", domain.MountApproved, at).
		Order("reservation_expires_at, id").Limit(100).Pluck("id", &ids).Error
	return ids, err
}
