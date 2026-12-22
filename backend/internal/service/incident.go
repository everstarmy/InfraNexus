package service

import (
	"context"
	"log/slog"
	"strings"
	"time"

	"github.com/google/uuid"

	apperr "infranexus/internal/core/errors"
	"infranexus/internal/core/logger"
	"infranexus/internal/core/requestmeta"
	"infranexus/internal/domain"
)

type incidentService struct {
	repo          domain.IncidentRepository
	notifications domain.NotificationService
	log           *slog.Logger
}

func NewIncidentService(repo domain.IncidentRepository, notifications domain.NotificationService, log *slog.Logger) domain.IncidentService {
	return &incidentService{repo, notifications, log}
}

func (s *incidentService) Query(ctx context.Context, q domain.IncidentQuery) (domain.IncidentPage, error) {
	if q.Scope != "" && q.Scope != "platform" && q.Scope != "device" || q.Offset < 0 || q.Offset > 1000000 {
		return domain.IncidentPage{}, apperr.ErrParamInvalid
	}
	page, err := s.repo.Query(ctx, q)
	for i, a := range page.Items {
		if a.NodeID != nil {
			page.Items[i].Title = domain.PlatformTitle(a.Code)
		}
	}
	return page, err
}

func (s *incidentService) Act(ctx context.Context, id, actor uuid.UUID, in domain.IncidentAction) error {
	in.Note = strings.TrimSpace(in.Note)
	if id == uuid.Nil || actor == uuid.Nil || in.Note == "" || len(in.Note) > 1024 || strings.ContainsRune(in.Note, 0) {
		return apperr.ErrParamInvalid
	}
	switch in.Action {
	case "maintenance", "dependency", "rule":
		now := time.Now().UTC()
		if in.Starts.IsZero() {
			in.Starts = now
		}
		if in.Starts.Before(now.Add(-time.Minute)) || !in.Until.After(now) || !in.Until.After(in.Starts) || in.Until.After(now.Add(366*24*time.Hour)) || in.Action == "dependency" && in.Reference == uuid.Nil {
			return apperr.ErrParamInvalid
		}
	case "repair", "release":
		if in.Reference == uuid.Nil {
			return apperr.ErrParamInvalid
		}
	case "closed", "acknowledged":
	default:
		return apperr.ErrParamInvalid
	}
	return s.repo.Act(ctx, id, actor, in)
}

func (s *incidentService) Dispatch(ctx context.Context) error {
	items, err := s.repo.Deliver(ctx)
	if err != nil {
		return err
	}
	s.notifications.PublishCommitted(items)
	return nil
}

func (s *incidentService) Run(ctx context.Context) {
	tick := time.NewTicker(10 * time.Second)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			run := requestmeta.WithTask(ctx, uuid.NewString(), "")
			if err := s.repo.Sweep(requestmeta.WithSQLPoll(run)); err != nil && ctx.Err() == nil {
				s.log.ErrorContext(run, "Incident sweep failed", append([]any{"component", "incident", "event", "incident.sweep_failed"}, logger.SafeError(err)...)...)
			}
			if err := s.Dispatch(requestmeta.WithSQLPoll(run)); err != nil && ctx.Err() == nil {
				s.log.ErrorContext(run, "Inbox delivery failed", append([]any{"component", "incident", "event", "incident.delivery_failed"}, logger.SafeError(err)...)...)
			}

		}
	}
}
