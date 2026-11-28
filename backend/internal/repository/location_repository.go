package repository

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"infranexus/internal/domain"
)

type locationInventoryRepository struct {
	*BaseRepository[domain.RackUnitAllocation, uuid.UUID]
}

func NewLocationInventoryRepository(db *gorm.DB) domain.LocationInventoryRepository {
	return &locationInventoryRepository{BaseRepository: NewBaseRepository[domain.RackUnitAllocation, uuid.UUID](db)}
}
func (r *locationInventoryRepository) RackUnits(ctx context.Context, id uuid.UUID) ([]domain.RackUnitAllocation, error) {
	var rows []domain.RackUnitAllocation
	err := r.DB(ctx).Table("dc_rack_unit_allocation u").
		Joins("LEFT JOIN ast_device d ON d.id = u.subject_id").
		Joins("LEFT JOIN ast_device_model_revision v ON v.id = d.device_model_revision_id").
		Joins("LEFT JOIN ast_device_model m ON m.id = v.model_id").
		Joins("LEFT JOIN org_company mfr ON mfr.id = d.manufacturer_id").
		Joins("LEFT JOIN ast_ticket o ON o.id = u.order_id").
		Select(`u.id, u.created_at, u.updated_at, u.deleted_at,
			u.order_id, u.task_id, u.rack_id, u.unit, u.subject_id, u.state,
			coalesce(d.asset_code, '') AS asset_code,
			concat_ws(' · ',
				nullif(trim(concat_ws(' ', nullif(mfr.name, ''), nullif(coalesce(nullif(m.model_name,''), m.name), ''))), ''),
				CASE WHEN coalesce(d.serial_number, '') <> '' THEN 'SN:' || d.serial_number END
			) AS device_label,
			coalesce(o.number, '') AS order_number`).
		Where("u.rack_id = ? AND u.deleted_at IS NULL", id).
		Order("u.unit DESC").
		Scan(&rows).Error
	return rows, err
}

func (r *locationInventoryRepository) MaxBinLayer(ctx context.Context, id uuid.UUID) (int, error) {
	var layer int
	err := r.DB(ctx).Model(&domain.Bin{}).Where("shelf_id = ?", id).Select("COALESCE(MAX(layer), 0)").Scan(&layer).Error
	return layer, err
}
