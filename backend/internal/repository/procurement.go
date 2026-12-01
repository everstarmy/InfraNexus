package repository

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"infranexus/internal/domain"
)

type procurementRepository struct{ db *gorm.DB }

func (r *procurementRepository) ContractContent(ctx context.Context, order, file uuid.UUID) ([]byte, error) {
	var row domain.OrderContract
	err := r.db.WithContext(ctx).Select("content").First(&row, "id=? AND purchase_batch_id=?", file, order).Error
	return row.Content, err
}

func (r *procurementRepository) SupplierSpend(ctx context.Context, q domain.AssetQuery, supplier *uuid.UUID) (domain.AssetRows[domain.SupplierSpend], error) {
	out := domain.AssetRows[domain.SupplierSpend]{Items: []domain.SupplierSpend{}, Page: q.Page, PageSize: q.PageSize}
	base := r.db.WithContext(ctx).Table("ast_purchase_batch b").Joins("JOIN org_company c ON c.id=b.supplier_id").Joins("JOIN ast_purchase_line l ON l.purchase_batch_id=b.id").Where("b.state IN ?", []string{"open", "completed", "closed"})
	if supplier != nil {
		base = base.Where("b.supplier_id=?", *supplier)
	}
	if q.CreatedFrom != nil {
		base = base.Where("b.opened_at>=?", *q.CreatedFrom)
	}
	if q.CreatedTo != nil {
		base = base.Where("b.opened_at<=?", *q.CreatedTo)
	}
	grouped := base.Select(`b.supplier_id,c.name AS supplier_name,count(distinct b.id) AS order_count,
 count(*) FILTER (WHERE l.unit_price_cents IS NULL) AS unpriced_lines,
 coalesce(sum(l.unit_price_cents*l.planned_quantity),0)::text AS ordered_cents,
 coalesce(sum(l.unit_price_cents*l.accepted_quantity),0)::text AS accepted_cents,
 coalesce(sum(l.unit_price_cents*(l.planned_quantity-l.accepted_quantity)) FILTER(WHERE b.state='open'),0)::text AS pending_cents,
 coalesce(sum(l.unit_price_cents*(l.planned_quantity-l.accepted_quantity)) FILTER(WHERE b.state='closed'),0)::text AS closed_cents`).Group("b.supplier_id,c.name")
	if err := r.db.WithContext(ctx).Table("(?) AS suppliers", grouped).Count(&out.Total).Error; err != nil {
		return out, err
	}
	err := grouped.Order("b.supplier_id").Offset((q.Page - 1) * q.PageSize).Limit(q.PageSize).Scan(&out.Items).Error
	return out, err
}

func (r *procurementRepository) DeviceContracts(ctx context.Context, device uuid.UUID) ([]domain.DeviceContract, error) {
	byDevice, err := r.ContractsForDevices(ctx, []uuid.UUID{device})
	if err != nil {
		return nil, err
	}
	return byDevice[device], nil
}

func (r *procurementRepository) ContractsForDevices(ctx context.Context, ids []uuid.UUID) (map[uuid.UUID][]domain.DeviceContract, error) {
	out := make(map[uuid.UUID][]domain.DeviceContract, len(ids))
	if len(ids) == 0 {
		return out, nil
	}
	for _, id := range ids {
		out[id] = []domain.DeviceContract{}
	}
	var rows []struct {
		DeviceID uuid.UUID
		domain.DeviceContract
	}
	if err := r.db.WithContext(ctx).Table("device_contract_history").Where("device_id IN ?", ids).Order("device_id,current DESC,created_at DESC,revision DESC,id DESC").Find(&rows).Error; err != nil {
		return nil, err
	}
	for _, row := range rows {
		out[row.DeviceID] = append(out[row.DeviceID], row.DeviceContract)
	}
	return out, nil
}

func (r *procurementRepository) ContractChoices(ctx context.Context, q domain.AssetQuery) (domain.AssetRows[domain.ContractChoice], error) {
	out := domain.AssetRows[domain.ContractChoice]{Page: q.Page, PageSize: q.PageSize, Items: []domain.ContractChoice{}}
	db := r.db.WithContext(ctx).Table("available_device_contracts")
	for _, f := range q.Filters {
		if f.Field == "category" {
			db = db.Where("category=?", f.Value)
		}
	}
	if q.Search != "" {
		pattern := containsPattern(q.Search)
		db = db.Where("number ILIKE ? OR source_number ILIKE ?", pattern, pattern)
	}
	if err := db.Count(&out.Total).Error; err != nil {
		return out, err
	}
	err := db.Order("created_at DESC,id DESC").Offset((q.Page - 1) * q.PageSize).Limit(q.PageSize).Find(&out.Items).Error
	return out, err
}

// The receiving unit of work wraps the entire batch, audit and idempotency receipt in one transaction.
func (r *procurementRepository) LinkContract(ctx context.Context, category string, id uuid.UUID, devices []uuid.UUID) (domain.ContractBatchResult, error) {
	out := domain.ContractBatchResult{ID: id, DeviceIDs: devices, Category: category}
	db := r.db.WithContext(ctx)
	if category == "purchase" {
		var batch struct{ ID uuid.UUID }
		if err := db.Raw("SELECT id FROM ast_purchase_batch WHERE id=? FOR UPDATE", id).Scan(&batch).Error; err != nil {
			return out, err
		}
	}
	var choice domain.ContractChoice
	if err := db.Table("available_device_contracts").Where("id=? AND category=?", id, category).Take(&choice).Error; err != nil {
		return out, err
	}
	var locked []struct{ ID uuid.UUID }
	if err := db.Raw("SELECT id FROM ast_device WHERE id IN ? ORDER BY id FOR UPDATE", devices).Scan(&locked).Error; err != nil {
		return out, err
	}
	if len(locked) != len(devices) {
		return out, gorm.ErrRecordNotFound
	}
	var links []struct{ DeviceID uuid.UUID }
	var err error
	if category == "purchase" {
		err = db.Raw(`INSERT INTO ast_device_purchase_contract(device_id,purchase_batch_id)
 SELECT d.id,? FROM ast_device d WHERE d.id IN ? AND NOT EXISTS
 (SELECT 1 FROM receipt_purchase_contracts p WHERE p.device_id=d.id AND p.source_id=?)
 ON CONFLICT DO NOTHING RETURNING device_id`, id, devices, id).Scan(&links).Error
	} else {
		err = db.Raw(`INSERT INTO ast_device_maintenance_contract(device_id,contract_id)
 SELECT id,? FROM ast_device WHERE id IN ? ON CONFLICT DO NOTHING RETURNING device_id`, id, devices).Scan(&links).Error
	}
	if err != nil {
		return out, err
	}
	added := make([]uuid.UUID, 0, len(links))
	for _, l := range links {
		added = append(added, l.DeviceID)
	}
	out.Linked = len(added)
	out.Existing = len(devices) - len(added)
	if len(added) == 0 {
		return out, nil
	}
	// Current maintenance is ordered by the contract registration date, independently of the association date.
	source := `SELECT device_id,warranty FROM device_contract_history WHERE current AND category='purchase' AND source_id=? AND device_id IN ?`
	extra := ""
	if category == "maintenance" {
		source = `SELECT d.id AS device_id,c.warranty FROM ast_device d JOIN ast_maintenance_contract c ON c.id=?
 LEFT JOIN ast_maintenance_contract old ON old.id=d.current_maintenance_contract_id
 WHERE d.id IN ? AND (old.id IS NULL OR (old.registered_at,old.id)<(c.registered_at,c.id))`
		extra = "current_maintenance_contract_id=?,"
	}
	args := []any{id, added}
	if category == "maintenance" {
		args = append(args, id)
	}
	err = db.Exec("WITH active AS ("+source+") UPDATE ast_device d SET "+extra+`
 warranty_months=coalesce((a.warranty->>'months')::int,0),warranty_start_date=(a.warranty->>'start_date')::date,
 warranty_end_date=(a.warranty->>'end_date')::date,warranty_provider=coalesce(a.warranty->>'provider',''),
 warranty_sla=coalesce(a.warranty->>'sla',''),warranty_contract_no=coalesce(a.warranty->>'contract_no',''),
 version=d.version+1,updated_at=now() FROM active a WHERE d.id=a.device_id`, args...).Error
	return out, err
}

func (r *procurementRepository) RenewalCounts(ctx context.Context) (domain.RenewalCounts, error) {
	var out domain.RenewalCounts
	err := r.db.WithContext(ctx).Table("device_warranty_renewal").Select("count(*) FILTER (WHERE bucket='expiring') AS expiring,count(*) FILTER (WHERE bucket='expired') AS expired,count(*) FILTER (WHERE bucket='unknown') AS unknown").Scan(&out).Error
	return out, err
}
func (r *procurementRepository) RenewalGroups(ctx context.Context, bucket string, q domain.AssetQuery) (domain.AssetRows[domain.RenewalGroup], error) {
	out := domain.AssetRows[domain.RenewalGroup]{Items: []domain.RenewalGroup{}, Page: q.Page, PageSize: q.PageSize}
	groups := r.db.WithContext(ctx).Table("device_warranty_renewal").
		Joins("LEFT JOIN (SELECT DISTINCT device_id FROM active_device_renewals) active USING (device_id)").Where("bucket=?", bucket).
		Select("group_key,coalesce(category,'') AS category,number,provider,count(*) AS devices,count(active.device_id) AS in_progress,min(end_date) AS first_end,max(end_date) AS last_end,min(remaining_days) AS remaining_days").
		Group("group_key,category,number,provider")
	if err := r.db.WithContext(ctx).Table("(?) AS groups", groups).Count(&out.Total).Error; err != nil {
		return out, err
	}
	err := groups.Order("first_end NULLS LAST,group_key").Offset((q.Page - 1) * q.PageSize).Limit(q.PageSize).Scan(&out.Items).Error
	return out, err
}

func (r *procurementRepository) RenewalProgress(ctx context.Context, ids []uuid.UUID, viewer *domain.WorkOrderViewer) (map[uuid.UUID]*domain.RenewalProgress, error) {
	out := make(map[uuid.UUID]*domain.RenewalProgress)
	if len(ids) == 0 {
		return out, nil
	}
	db := r.db.WithContext(ctx)
	q := db.Table("active_device_renewals AS a").Where("a.device_id IN ?", ids)
	columns := "DISTINCT ON (a.device_id) a.device_id,a.state"
	// Older installations can have overlapping drafts. Prefer a visible order, then the oldest.
	if viewer != nil {
		visible := applyOrderVisibilityFilter(db.Model(&domain.MountOrder{}), *viewer).Select("ast_ticket.id,ast_ticket.number")
		q = q.Joins("LEFT JOIN (?) visible ON visible.id=a.order_id", visible).Order("a.device_id,(visible.id IS NULL)")
		columns += ",visible.id AS order_id,visible.number"
	} else {
		q = q.Order("a.device_id")
	}
	var rows []domain.RenewalProgress
	if err := q.Select(columns).Order("a.created_at,a.order_id").Scan(&rows).Error; err != nil {
		return nil, err
	}
	for i := range rows {
		out[rows[i].DeviceID] = &rows[i]
	}
	return out, nil
}
