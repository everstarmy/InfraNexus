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
