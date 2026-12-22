package domain

import (
	"context"
	"time"

	"github.com/google/uuid"
	"gorm.io/datatypes"
)

const (
	NotificationCategoryWorkOrder = "work_order"

	NotificationEventApprovalRequired   = "work_order.approval_required"
	NotificationEventApproved           = "work_order.approved"
	NotificationEventRejected           = "work_order.rejected"
	NotificationEventExecutionAssigned  = "work_order.execution_assigned"
	NotificationEventAcceptanceRequired = "work_order.acceptance_required"
	NotificationEventReturned           = "work_order.returned"
	NotificationEventCompleted          = "work_order.completed"
	NotificationEventCanceled           = "work_order.canceled"

	NotificationActionPending  = "pending"
	NotificationActionResolved = "resolved"
)

type Notification struct {
	ID             uuid.UUID      `gorm:"type:uuid;primaryKey" json:"id"`
	RecipientID    uuid.UUID      `gorm:"type:uuid;not null;index" json:"recipient_id"`
	Category       string         `gorm:"size:32;not null;default:'work_order'" json:"category"`
	EventType      string         `gorm:"size:64;not null" json:"event_type"`
	Title          string         `gorm:"size:256;not null" json:"title"`
	Body           string         `gorm:"size:1024;not null;default:''" json:"body"`
	ResourceType   string         `gorm:"size:32;not null;default:''" json:"resource_type"`
	ResourceID     *uuid.UUID     `gorm:"type:uuid" json:"resource_id,omitempty"`
	ActionURL      string         `gorm:"size:256;not null;default:''" json:"action_url"`
	Payload        datatypes.JSON `gorm:"type:jsonb;not null;default:'{}'" json:"payload"`
	ActionRequired bool           `gorm:"not null;default:false" json:"action_required"`
	ActionState    string         `gorm:"size:24;not null;default:''" json:"action_state"`
	ReadAt         *time.Time     `json:"read_at,omitempty"`
	CreatedAt      time.Time      `gorm:"not null" json:"created_at"`
}

func (Notification) TableName() string { return "sys_notification" }

type NotificationListResult struct {
	Items       []Notification `json:"items"`
	Total       int64          `json:"total"`
	UnreadCount int64          `json:"unread_count"`
	Page        int            `json:"page"`
	PageSize    int            `json:"page_size"`
}

type NotificationStreamEvent struct {
	Event        string        `json:"event"`
	Notification *Notification `json:"notification,omitempty"`
	ResourceType string        `json:"resource_type,omitempty"`
	ResourceID   *uuid.UUID    `json:"resource_id,omitempty"`
}

type NotificationRepository interface {
	CreateBatch(ctx context.Context, items []Notification) error
	ListByRecipient(ctx context.Context, recipientID uuid.UUID, q ManagedQuery, unreadOnly bool) (NotificationListResult, error)
	MarkRead(ctx context.Context, recipientID, id uuid.UUID, at time.Time) (bool, error)
	MarkAllRead(ctx context.Context, recipientID uuid.UUID, at time.Time) error
	ResolveByResource(ctx context.Context, resourceType string, resourceID uuid.UUID, eventTypes []string) ([]uuid.UUID, error)
}

type NotificationService interface {
	PublishCommitted([]Notification)
	List(ctx context.Context, recipientID uuid.UUID, q ManagedQuery, unreadOnly bool) (NotificationListResult, error)
	MarkRead(ctx context.Context, recipientID, id uuid.UUID) error
	MarkAllRead(ctx context.Context, recipientID uuid.UUID) error
	Send(ctx context.Context, items []Notification) error
	ResolveResource(ctx context.Context, resourceType string, resourceID uuid.UUID, eventTypes ...string) error
	Subscribe(userID uuid.UUID) (<-chan NotificationStreamEvent, func())
}
