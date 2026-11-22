package repository

import (
	"context"
	"database/sql"

	"github.com/google/uuid"
	"gorm.io/datatypes"
	"gorm.io/gorm"

	"infranexus/internal/domain"
)

type quickProgressRepository struct{ db *gorm.DB }

func (r *quickProgressRepository) Get(ctx context.Context, orderID uuid.UUID) (domain.QuickProgress, error) {
	var row struct {
		State        string
		OrderVersion int64
		Lines        datatypes.JSONType[[]domain.QuickLineProgress]
		Operators    datatypes.JSONType[[]domain.QuickOperator]
	}
	// The order, all line counts and the operator list share a PostgreSQL snapshot.
	result := r.db.WithContext(ctx).Raw(`
WITH order_items AS (
  SELECT line_id, operator_id, photo_count, receipt_id, review_item_id
  FROM ast_quick_item WHERE order_id = @order_id
), quick_counts AS (
  SELECT line_id, count(*) AS registered_count,
         count(*) FILTER (WHERE receipt_id IS NULL AND photo_count = 0) AS missing_photo_count,
         count(*) FILTER (WHERE receipt_id IS NULL AND photo_count > 0) AS ready_count,
         count(*) FILTER (WHERE review_item_id IS NOT NULL) AS review_count
  FROM order_items GROUP BY line_id
), progress_lines AS (
  SELECT l.id AS line_id, l.line_no, l.device_model_revision_id, l.planned_quantity, l.accepted_quantity,
         coalesce(q.registered_count, 0) AS registered_count,
         coalesce(q.missing_photo_count, 0) AS missing_photo_count,
         coalesce(q.ready_count, 0) AS ready_count,
         coalesce(q.review_count, 0) AS review_count
  FROM ast_purchase_line l LEFT JOIN quick_counts q ON q.line_id = l.id
  WHERE l.purchase_batch_id = @order_id
), operators AS (
  SELECT u.id, coalesce(nullif(btrim(u.nickname), ''), u.username) AS name
  FROM (SELECT DISTINCT operator_id FROM order_items) registrations
  JOIN users u ON u.id = registrations.operator_id
)
SELECT b.state, b.version AS order_version,
       coalesce((SELECT jsonb_agg(to_jsonb(l) ORDER BY l.line_no) FROM progress_lines l), '[]'::jsonb) AS lines,
       coalesce((SELECT jsonb_agg(to_jsonb(o) ORDER BY o.name, o.id) FROM operators o), '[]'::jsonb) AS operators
FROM ast_purchase_batch b WHERE b.id = @order_id`, sql.Named("order_id", orderID)).Scan(&row)
	if result.Error != nil {
		return domain.QuickProgress{}, result.Error
	}
	if result.RowsAffected == 0 {
		return domain.QuickProgress{}, gorm.ErrRecordNotFound
	}
	progress := domain.QuickProgress{State: row.State, OrderVersion: row.OrderVersion, Lines: row.Lines.Data(), Operators: row.Operators.Data()}
	for _, line := range progress.Lines {
		progress.Totals.PlannedQuantity += line.PlannedQuantity
		progress.Totals.RegisteredCount += line.RegisteredCount
		progress.Totals.MissingPhotoCount += line.MissingPhotoCount
		progress.Totals.ReadyCount += line.ReadyCount
		progress.Totals.ReviewCount += line.ReviewCount
		progress.Totals.AcceptedQuantity += line.AcceptedQuantity
	}
	return progress, nil
}
