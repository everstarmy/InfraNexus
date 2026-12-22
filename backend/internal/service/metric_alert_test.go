package service

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"testing"
	"time"

	apperr "infranexus/internal/core/errors"
	"infranexus/internal/domain"
)

func TestStorageSignals(t *testing.T) {
	at := time.Date(2026, 12, 23, 10, 0, 0, 0, time.UTC)
	r := domain.DefaultStorageRules()
	m := &domain.MetricStorage{MetricMaintenance: domain.MetricMaintenance{CheckedAt: &at, MaintenanceAt: &at}, Tiers: make([]domain.MetricStorageTier, 4)}
	m.Tiers[0].At = at
	var db *domain.TaskCapacity
	get := func(code string) domain.PlatformSignal {
		t.Helper()
		for _, s := range storageSignals(at, m, r, db) {
			if s.Code == code {
				return s
			}
		}
		t.Fatal("missing", code)
		return domain.PlatformSignal{}
	}
	capacity := func() domain.PlatformSignal { return get(domain.PlatformCapacity) }
	if !capacity().Evidence.IsZero() {
		t.Fatal("no budget")
	}
	daily := int64(1 << 20)
	db = &domain.TaskCapacity{CapacityPoint: domain.CapacityPoint{At: at, DatabaseBytes: 70 << 20}, BudgetBytes: 100 << 20, DailyBytes: &daily}
	if !capacity().Bad {
		t.Fatal("forecast threshold")
	}
	r.BudgetMiB = 100
	m.Bytes = 87 << 20
	if s := capacity(); s.Bad || s.Healthy {
		t.Fatal("hysteresis")
	}
	m.Bytes = 90 << 20
	if !capacity().Bad {
		t.Fatal("warning")
	}
	m.Bytes = 100 << 20
	if capacity().Level != "critical" {
		t.Fatal("critical")
	}
	m.Bytes = 85 << 20
	if !capacity().Healthy {
		t.Fatal("clear threshold")
	}
	m.MaintenanceFailed = true
	m.FailureStage = domain.MetricDeferred
	if !get(domain.PlatformCleanup).Evidence.IsZero() || !get(domain.PlatformCompress).Evidence.IsZero() {
		t.Fatal("deferred")
	}
	m.FailureStage = domain.MetricCleanup
	if !get(domain.PlatformCleanup).Bad || !get(domain.PlatformCompress).Evidence.IsZero() {
		t.Fatal("cleanup stage")
	}
	m.FailureStage = domain.MetricCompression
	if !get(domain.PlatformCompress).Bad || !get(domain.PlatformCleanup).Healthy {
		t.Fatal("compression stage")
	}
	m.Pending = 1
	if s := get(domain.PlatformRefresh); !s.Bad || s.Delay != 5*time.Minute {
		t.Fatal("backlog")
	}
	old := at.Add(-4 * time.Minute)
	m.CheckedAt = &old
	if !get(domain.PlatformSampling).Bad || !capacity().Evidence.IsZero() || !get(domain.PlatformRefresh).Evidence.IsZero() {
		t.Fatal("stale telemetry")
	}
	m.Unavailable = true
	if s := get(domain.PlatformSampling); !s.Bad || s.Delay != 3*time.Minute {
		t.Fatal("missing snapshot grace")
	}
}

type maintenanceProbe struct {
	domain.MetricRepository
	fail     error
	cancel   context.CancelFunc
	recorded domain.MetricMaintenance
}

func (p *maintenanceProbe) Refresh(context.Context) error { return nil }
func (p *maintenanceProbe) Retain(context.Context, map[string]time.Time, time.Time) error {
	return p.fail
}
func (p *maintenanceProbe) SampleStorage(context.Context, time.Time) error { return nil }
func (p *maintenanceProbe) RecordMaintenance(_ context.Context, r domain.MetricMaintenance) error {
	p.recorded = r
	p.cancel()
	return nil
}

func TestMetricMaintenanceStages(t *testing.T) {
	for _, tc := range []struct {
		err   error
		stage string
	}{
		{nil, ""}, {apperr.ErrResourceConflict, domain.MetricDeferred},
		{errors.New("transaction"), domain.MetricCleanup},
		{errors.Join(domain.ErrMetricCompression, errors.New("chunk")), domain.MetricCompression},
	} {
		ctx, cancel := context.WithTimeout(t.Context(), time.Second)
		p := &maintenanceProbe{fail: tc.err, cancel: cancel}
		svc, err := NewMetricService(p, domain.MetricRetention{}, slog.New(slog.NewTextHandler(io.Discard, nil)))
		if err != nil {
			cancel()
			t.Fatal(err)
		}
		svc.Run(ctx)
		cancel()
		if p.recorded.MaintenanceAt == nil || p.recorded.MaintenanceFailed != (tc.err != nil) || p.recorded.FailureStage != tc.stage {
			t.Fatal("wrong maintenance status", tc.stage)
		}
	}
}
