package repository

import (
	"context"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"infranexus/internal/domain"
)

type notificationRepository struct {
	db *gorm.DB
}

func NewNotificationRepository(db *gorm.DB) domain.NotificationRepository {
	return &notificationRepository{db: db}
}

func (r *notificationRepository) CreateBatch(ctx context.Context, items []domain.Notification) error {
	if len(items) == 0 {
		return nil
	}
	return r.db.WithContext(ctx).Create(&items).Error
}

func (r *notificationRepository) ListByRecipient(
	ctx context.Context,
	recipientID uuid.UUID,
	q domain.ManagedQuery,
	unreadOnly bool,
) (domain.NotificationListResult, error) {
	base := r.db.WithContext(ctx).Model(&domain.Notification{}).Where("recipient_id = ?", recipientID)
	var unread int64
	if err := base.Where("read_at IS NULL").Count(&unread).Error; err != nil {
		return domain.NotificationListResult{}, err
	}
	query := r.db.WithContext(ctx).Model(&domain.Notification{}).Where("recipient_id = ?", recipientID)
	if unreadOnly {
		query = query.Where("read_at IS NULL")
	}
	items, total, err := managedPage[domain.Notification](query, q, "created_at DESC, id DESC")
	if err != nil {
		return domain.NotificationListResult{}, err
	}
	return domain.NotificationListResult{
		Items:       items,
		Total:       total,
		UnreadCount: unread,
		Page:        q.Page,
		PageSize:    q.PageSize,
	}, nil
}

func (r *notificationRepository) MarkRead(ctx context.Context, recipientID, id uuid.UUID, at time.Time) (bool, error) {
	res := r.db.WithContext(ctx).Model(&domain.Notification{}).
		Where("id = ? AND recipient_id = ?", id, recipientID).
		Updates(map[string]any{"read_at": gorm.Expr("coalesce(read_at, ?)", at)})
	if res.Error != nil {
		return false, res.Error
	}
	if res.RowsAffected == 0 {
		var count int64
		if err := r.db.WithContext(ctx).Model(&domain.Notification{}).
			Where("id = ? AND recipient_id = ?", id, recipientID).
			Count(&count).Error; err != nil {
			return false, err
		}
		return count > 0, nil
	}
	return true, nil
}

func (r *notificationRepository) MarkAllRead(ctx context.Context, recipientID uuid.UUID, at time.Time) error {
	return r.db.WithContext(ctx).Model(&domain.Notification{}).
		Where("recipient_id = ? AND read_at IS NULL", recipientID).
		Update("read_at", at).Error
}

func (r *notificationRepository) ResolveByResource(
	ctx context.Context,
	resourceType string,
	resourceID uuid.UUID,
	eventTypes []string,
) ([]uuid.UUID, error) {
	db := r.db.WithContext(ctx).Model(&domain.Notification{}).
		Where("resource_type = ? AND resource_id = ? AND action_required = true AND action_state = ?",
			resourceType, resourceID, domain.NotificationActionPending)
	if len(eventTypes) > 0 {
		db = db.Where("event_type IN ?", eventTypes)
	}
	var recipients []uuid.UUID
	if err := db.Distinct("recipient_id").Pluck("recipient_id", &recipients).Error; err != nil {
		return nil, err
	}
	if len(recipients) == 0 {
		return nil, nil
	}
	now := time.Now().UTC()
	updateDB := r.db.WithContext(ctx).Model(&domain.Notification{}).
		Where("resource_type = ? AND resource_id = ? AND action_required = true AND action_state = ?",
			resourceType, resourceID, domain.NotificationActionPending)
	if len(eventTypes) > 0 {
		updateDB = updateDB.Where("event_type IN ?", eventTypes)
	}
	if err := updateDB.Updates(map[string]any{
		"action_state": domain.NotificationActionResolved,
		"read_at":      gorm.Expr("coalesce(read_at, ?)", now),
	}).Error; err != nil {
		return nil, err
	}
	return recipients, nil
}
