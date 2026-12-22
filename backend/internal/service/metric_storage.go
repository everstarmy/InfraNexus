package service

import (
	"context"
	"time"

	"infranexus/internal/core/logger"
	"infranexus/internal/domain"
)

func (s *metricService) Storage(ctx context.Context, at time.Time) *domain.MetricStorage {
	if s.repo == nil {
		return nil
	}
	bounded, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	data, err := s.repo.StorageSnapshot(bounded, at)
	if err != nil {
		if ctx.Err() == nil {
			s.log.WarnContext(ctx, "Metric storage snapshot unavailable", append([]any{"event", "collection.metric_snapshot_failed"}, logger.SafeError(err)...)...)
		}
		return &domain.MetricStorage{Unavailable: true}
	}
	return summarizeStorage(data, at)
}

func summarizeStorage(data domain.MetricStorageSnapshot, at time.Time) *domain.MetricStorage {
	out := &domain.MetricStorage{MetricMaintenance: data.MetricMaintenance, Tiers: []domain.MetricStorageTier{}}
	floors := map[string]domain.MetricFloor{}
	for _, f := range data.Floors {
		floors[f.Tier] = f
		out.CleanedAt = f.CleanedAt
	}
	if len(data.History) == 0 {
		return out
	}
	var totals []domain.CapacityPoint
	for len(data.History) >= 4 {
		group := data.History[:4]
		points := map[string]domain.MetricStoragePoint{}
		for _, p := range group {
			if p.At.Equal(group[0].At) {
				points[p.Tier] = p
			}
		}
		if len(points) != 4 {
			break
		}
		total := domain.CapacityPoint{At: group[0].At}
		for _, key := range []string{"raw", "5m", "1h", "1d"} {
			p, ok := points[key]
			if !ok {
				return &domain.MetricStorage{Unavailable: true}
			}
			total.DatabaseBytes += p.Bytes
			if len(totals) == 0 {
				f := floors[key]
				out.Tiers = append(out.Tiers, domain.MetricStorageTier{MetricStoragePoint: p, Cutoff: f.Cutoff, RemovedChunks: f.RemovedChunks})
			}
		}
		totals = append(totals, total)
		data.History = data.History[4:]
	}
	if len(totals) == 0 {
		return &domain.MetricStorage{Unavailable: true}
	}
	out.Bytes = totals[0].DatabaseBytes
	out.DailyBytes, out.ForecastBytes = projectStorage(totals, at)
	return out
}
