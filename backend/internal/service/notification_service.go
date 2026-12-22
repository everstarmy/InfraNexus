package service

import (
	"context"
	"sync"
	"time"

	"github.com/google/uuid"

	"infranexus/internal/domain"
)

type notificationService struct {
	repo domain.NotificationRepository

	mu   sync.RWMutex
	subs map[uuid.UUID]map[chan domain.NotificationStreamEvent]struct{}
}

func NewNotificationService(repo domain.NotificationRepository) domain.NotificationService {
	return &notificationService{
		repo: repo,
		subs: make(map[uuid.UUID]map[chan domain.NotificationStreamEvent]struct{}),
	}
}

func (s *notificationService) List(
	ctx context.Context,
	recipientID uuid.UUID,
	q domain.ManagedQuery,
	unreadOnly bool,
) (domain.NotificationListResult, error) {
	return s.repo.ListByRecipient(ctx, recipientID, q, unreadOnly)
}

func (s *notificationService) MarkRead(ctx context.Context, recipientID, id uuid.UUID) error {
	found, err := s.repo.MarkRead(ctx, recipientID, id, time.Now().UTC())
	if err != nil {
		return err
	}
	if !found {
		return domain.ErrManagedNotFound
	}
	return nil
}

func (s *notificationService) MarkAllRead(ctx context.Context, recipientID uuid.UUID) error {
	return s.repo.MarkAllRead(ctx, recipientID, time.Now().UTC())
}

func (s *notificationService) Send(ctx context.Context, items []domain.Notification) error {
	if len(items) == 0 {
		return nil
	}
	now := time.Now().UTC()
	for i := range items {
		if items[i].ID == uuid.Nil {
			items[i].ID = newServiceUUID()
		}
		if items[i].Category == "" {
			items[i].Category = domain.NotificationCategoryWorkOrder
		}
		if len(items[i].Payload) == 0 {
			items[i].Payload = []byte("{}")
		}
		if items[i].CreatedAt.IsZero() {
			items[i].CreatedAt = now
		}
	}
	if err := s.repo.CreateBatch(ctx, items); err != nil {
		return err
	}
	s.PublishCommitted(items)
	return nil
}
func (s *notificationService) PublishCommitted(items []domain.Notification) {
	for i := range items {
		n := items[i]
		s.publish(n.RecipientID, domain.NotificationStreamEvent{
			Event:        "notification",
			Notification: &n,
		})
	}
}

func (s *notificationService) ResolveResource(
	ctx context.Context,
	resourceType string,
	resourceID uuid.UUID,
	eventTypes ...string,
) error {
	recipients, err := s.repo.ResolveByResource(ctx, resourceType, resourceID, eventTypes)
	if err != nil {
		return err
	}
	idCopy := resourceID
	for _, recipientID := range recipients {
		s.publish(recipientID, domain.NotificationStreamEvent{
			Event:        "notification.resolved",
			ResourceType: resourceType,
			ResourceID:   &idCopy,
		})
	}
	return nil
}

func (s *notificationService) Subscribe(userID uuid.UUID) (<-chan domain.NotificationStreamEvent, func()) {
	ch := make(chan domain.NotificationStreamEvent, 16)
	s.mu.Lock()
	if s.subs[userID] == nil {
		s.subs[userID] = make(map[chan domain.NotificationStreamEvent]struct{})
	}
	s.subs[userID][ch] = struct{}{}
	s.mu.Unlock()

	cancel := func() {
		s.mu.Lock()
		if set := s.subs[userID]; set != nil {
			delete(set, ch)
			if len(set) == 0 {
				delete(s.subs, userID)
			}
		}
		s.mu.Unlock()
	}
	return ch, cancel
}

func (s *notificationService) publish(userID uuid.UUID, event domain.NotificationStreamEvent) {
	s.mu.RLock()
	set := s.subs[userID]
	if len(set) == 0 {
		s.mu.RUnlock()
		return
	}
	targets := make([]chan domain.NotificationStreamEvent, 0, len(set))
	for ch := range set {
		targets = append(targets, ch)
	}
	s.mu.RUnlock()

	for _, ch := range targets {
		select {
		case ch <- event:
		default:
		}
	}
}
