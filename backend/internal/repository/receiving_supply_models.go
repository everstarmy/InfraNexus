package repository

import (
	"context"
	"strings"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"infranexus/internal/domain"
)

type supplyModelRepository struct {
	domain.AssetRepository[domain.SupplierDeviceModel]
	db *gorm.DB
}

func newSupplyModelRepository(db *gorm.DB) domain.SupplyModelRepository {
	return &supplyModelRepository{newAssetRepository[domain.SupplierDeviceModel](db, "ast_supplier_device_model"), db}
}

func (r *supplyModelRepository) ListViews(ctx context.Context, in domain.AssetQuery, owner uuid.UUID, byModel bool) (domain.AssetRows[domain.SupplyModelView], error) {
	out := domain.AssetRows[domain.SupplyModelView]{Items: []domain.SupplyModelView{}, Page: in.Page, PageSize: in.PageSize}
	q := r.db.WithContext(ctx).Table("ast_supplier_device_model AS rel").
		Joins("JOIN org_company AS supplier ON supplier.id = rel.supplier_id").
		Joins("JOIN ast_device_model AS model ON model.id = rel.device_model_id")
	if byModel {
		q = q.Where("rel.device_model_id = ?", owner)
	} else {
		q = q.Where("rel.supplier_id = ?", owner)
	}
	for _, filter := range in.Filters {
		switch filter.Field {
		case "status":
			q = q.Where("rel.status = ?", filter.Value)
		case "counterpart_ids":
			if byModel {
				q = q.Where("rel.supplier_id IN ?", filter.Value)
			} else {
				q = q.Where("rel.device_model_id IN ?", filter.Value)
			}
		}
	}
	if in.Search != "" {
		pattern := "%" + strings.NewReplacer("\\", "\\\\", "%", "\\%", "_", "\\_").Replace(in.Search) + "%"
		if byModel {
			q = q.Where("(supplier.name ILIKE ? OR supplier.short_name ILIKE ?)", pattern, pattern)
		} else {
			q = q.Where("(model.name ILIKE ? OR model.model_name ILIKE ?)", pattern, pattern)
		}
	}
	if err := q.Count(&out.Total).Error; err != nil {
		return out, err
	}
	err := q.Select(`rel.*, supplier.name AS supplier_name, supplier.type AS supplier_type,
		supplier.status AS supplier_status, model.name AS device_model_name,
		model.model_name AS device_model_number, model.status AS device_model_status`).
		Order("rel.created_at DESC, rel.id DESC").Limit(in.PageSize).Offset((in.Page - 1) * in.PageSize).Scan(&out.Items).Error
	return out, err
}
