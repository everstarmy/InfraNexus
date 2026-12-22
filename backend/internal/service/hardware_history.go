package service

import (
	"context"
	"strings"
	"time"

	"github.com/google/uuid"
	apperr "infranexus/internal/core/errors"
	"infranexus/internal/domain"
)

type hardwareHistory struct {
	repo domain.HardwareHistoryRepository
}

func NewHardwareHistoryService(repo domain.HardwareHistoryRepository) domain.HardwareHistoryService {
	return &hardwareHistory{repo}
}
func (s *hardwareHistory) History(ctx context.Context, id uuid.UUID, at time.Time, version int64) (domain.HardwareHistory, error) {
	if id == uuid.Nil || version < 0 {
		return domain.HardwareHistory{}, apperr.ErrParamInvalid
	}
	return s.repo.History(ctx, id, at, version)
}
func (s *hardwareHistory) Review(ctx context.Context, id, actor uuid.UUID, r domain.HardwareReview) error {
	r.Note = strings.TrimSpace(r.Note)
	if id == uuid.Nil || actor == uuid.Nil || r.EvidenceID == uuid.Nil || r.ActionID != nil && *r.ActionID == uuid.Nil || r.Note == "" || len([]rune(r.Note)) > 500 || strings.ContainsRune(r.Note, 0) {
		return apperr.ErrParamInvalid
	}
	return s.repo.Review(ctx, id, actor, r)
}
