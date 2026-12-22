package service

import (
	"context"
	"log/slog"
	"time"

	"github.com/google/uuid"

	"infranexus/internal/config"
	"infranexus/internal/core/logger"
	"infranexus/internal/core/requestmeta"
	"infranexus/internal/domain"
)

func RunTaskArchive(ctx context.Context, repo domain.TaskArchiveRepository, cfg *config.Config, log *slog.Logger) {
	const limit = 2500
	for ctx.Err() == nil {
		run, cancel := context.WithTimeout(requestmeta.WithTask(ctx, uuid.NewString(), ""), 30*time.Second)
		result, err := repo.Maintain(run, time.Now().UTC(), cfg.Retention.Enabled, max(30, cfg.Collection.TaskDays), limit)
		delay := time.Minute
		if err != nil && ctx.Err() == nil {
			log.ErrorContext(run, "Task archival failed", append([]any{"component", "collection.archive", "event", "collection.archive_failed"}, logger.SafeError(err)...)...)
		} else if result.Removed > 0 || result.Moved > 0 {
			log.InfoContext(run, "Task archive updated", "component", "collection.archive", "event", "collection.archive_updated", "archived", result.Moved, "expired", result.Removed)
		}
		cancel()
		if result.Scanned == limit || result.Removed > 0 {
			delay = 500 * time.Millisecond
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(delay):
		}
	}
}

func forecastCapacity(data domain.OverviewSnapshot, at time.Time, cfg *config.Config) *domain.TaskCapacity {
	if data.Capacity == nil || len(data.CapacityHistory) == 0 {
		return nil
	}
	c := *data.Capacity
	c.CapacityPoint = data.CapacityHistory[0]
	c.Days = 30
	if cfg != nil {
		c.BudgetBytes = cfg.Collection.DatabaseBudgetGiB << 30
		c.Enabled = cfg.Retention.Enabled
		c.Days = max(30, cfg.Collection.TaskDays)
	}
	if c.BudgetBytes > 0 && c.DatabaseBytes >= c.BudgetBytes {
		zero := 0.0
		c.DaysLeft = &zero
	}
	c.DailyBytes, c.ForecastBytes = projectStorage(data.CapacityHistory, at)
	if c.DailyBytes == nil {
		return &c
	}
	daily := *c.DailyBytes
	if c.BudgetBytes > c.DatabaseBytes && daily > 0 {
		left := float64(c.BudgetBytes-c.DatabaseBytes) / float64(daily)
		c.DaysLeft = &left
	}
	return &c
}

func projectStorage(history []domain.CapacityPoint, at time.Time) (*int64, *int64) {
	c := history[0]
	if at.Sub(c.At) > 2*time.Hour {
		return nil, nil
	}
	// Require at least a day of contiguous hourly samples. A restart gap
	// or a shrink must not produce a misleading exhaustion date.
	oldest := c
	for _, p := range history[1:] {
		if oldest.At.Sub(p.At) != time.Hour || c.At.Sub(p.At) > 7*24*time.Hour {
			break
		}
		oldest = p
	}
	span := c.At.Sub(oldest.At)
	if span < 24*time.Hour {
		return nil, nil
	}
	daily := int64(float64(c.DatabaseBytes-oldest.DatabaseBytes) * 24 / span.Hours())

	projected := c.DatabaseBytes + 30*max(daily, 0)
	return &daily, &projected
}
