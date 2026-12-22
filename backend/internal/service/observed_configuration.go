package service

import (
	"context"

	"github.com/google/uuid"
	apperr "infranexus/internal/core/errors"
	"infranexus/internal/domain"
)

type configHistory struct {
	repo domain.ConfigHistoryRepository
}

func NewConfigHistoryService(repo domain.ConfigHistoryRepository) domain.ConfigHistoryService {
	return &configHistory{repo}
}
func (s *configHistory) Revisions(ctx context.Context, q domain.ConfigHistoryQuery) ([]domain.ConfigRevision, error) {
	if q.DeviceID == uuid.Nil || q.Before < 0 || q.Version < 0 || q.Version > 0 && q.Before > 0 {
		return nil, apperr.ErrParamInvalid
	}
	return s.repo.Revisions(ctx, q)
}
