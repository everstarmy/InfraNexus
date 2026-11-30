package repository

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"infranexus/internal/domain"
)

type warrantyRepairReader struct{ db *gorm.DB }

// The warehouse queue shows only open advances, oldest first. Device history
// includes both supply modes and keeps its reverse chronological order.
func (r warrantyRepairReader) List(ctx context.Context, device *uuid.UUID, query domain.AssetQuery) (domain.AssetRows[domain.WarrantyRepairRow], error) {
	out := domain.AssetRows[domain.WarrantyRepairRow]{Page: query.Page, PageSize: query.PageSize, Items: []domain.WarrantyRepairRow{}}
	rows := r.db.WithContext(ctx).Table("ast_warranty_repair AS w")
	order := "w.created_at ASC, w.id ASC"
	if device == nil {
		rows = rows.Where("w.supply = 'stock' AND w.received_id IS NULL")
	} else {
		rows = rows.Where("w.device_id = ?", *device)
		order = "w.created_at DESC, w.id DESC"
	}
	if query.CreatedFrom != nil {
		rows = rows.Where("w.created_at >= ?", *query.CreatedFrom)
	}
	if query.CreatedTo != nil {
		rows = rows.Where("w.created_at <= ?", *query.CreatedTo)
	}
	if err := rows.Count(&out.Total).Error; err != nil {
		return out, err
	}
	err := rows.Joins("JOIN ast_ticket t ON t.id=w.order_id").
		Joins("JOIN part_item f ON f.id=w.failed_id JOIN part_item i ON i.id=w.installed_id").
		Joins("LEFT JOIN users u ON u.id=w.follower_id").
		Select(`w.*, coalesce(nullif(u.nickname,''),u.username,'') AS follower_name, coalesce(w.received_id IS NULL AND w.promised_date < (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Shanghai')::date,false) AS overdue, t.number AS order_number,
    COALESCE(f.serial_number,f.internal_code) AS failed_label,
    COALESCE(i.serial_number,i.internal_code) AS installed_label,
    CASE WHEN w.supply='stock' AND w.received_id IS NULL THEN
     GREATEST(0,FLOOR(EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP-w.created_at))/86400))::integer
    ELSE 0 END AS waiting_days`).
		Order(order).Limit(query.PageSize).Offset((query.Page - 1) * query.PageSize).Scan(&out.Items).Error
	return out, err
}
