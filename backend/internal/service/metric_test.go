package service

import (
	"context"
	"log/slog"
	"testing"
	"time"

	"github.com/google/uuid"
	"infranexus/internal/domain"
)

type metricFixture struct{ domain.MetricRepository }

func (metricFixture) Read(_ context.Context, q domain.MetricQuery) ([]domain.MetricBucket, error) {
	zero := 0.0
	return []domain.MetricBucket{{Value: &zero, Time: q.From, PeriodSeconds: 60}, {Time: q.From.Add(3 * time.Minute), PeriodSeconds: 60, Value: &zero}}, nil
}
func TestMetricWindows(t *testing.T) {
	now := time.Date(2026, 12, 18, 12, 0, 0, 0, time.UTC)
	s, err := NewMetricService(metricFixture{}, domain.MetricRetention{}, slog.Default())
	if err != nil {
		t.Fatal(err)
	}
	s.(*metricService).now = func() time.Time { return now }
	for _, tc := range []struct {
		hours, age   int
		tier, expect string
	}{
		{1, 0, "auto", "raw"}, {24, 0, "", "raw"}, {7 * 24, 0, "auto", "5m"}, {30 * 24, 0, "auto", "1h"}, {365 * 24, 0, "auto", "1d"},
		{1, 45, "auto", "5m"}, {1, 120, "auto", "1h"}, {1, 400, "auto", "1d"}, {1, 45, "raw", ""}, {1, 100, "5m", ""}, {1, 420, "1h", ""}, {1, 1920, "1d", ""}, {1, 0, "5m", "5m"},
	} {
		to := now.AddDate(0, 0, -tc.age)
		q := domain.MetricQuery{DeviceID: uuid.New(), Subject: "0/1", Key: "port_rx_rate", Tier: tc.tier, From: to.Add(-time.Duration(tc.hours) * time.Hour), To: to}
		out, err := s.Series(t.Context(), q)
		if tc.expect == "" {
			if err == nil {
				t.Fatalf("accepted expired range %+v", tc)
			}
			continue
		}
		if err != nil || out.Tier != tc.expect || out.Points[0].Gap || !out.Points[1].Gap {
			t.Fatalf("wrong resolution or continuity %+v: %v", tc, err)
		}
	}
	if _, err := NewMetricService(metricFixture{}, domain.MetricRetention{CompressDays: 7, RawDays: 6, FiveMinuteDays: 90, HourlyDays: 365, DailyDays: 1825}, slog.Default()); err == nil {
		t.Fatal("invalid retention accepted")
	}
}

func TestMetricStorageProjection(t *testing.T) {
	now := time.Date(2026, 12, 22, 13, 0, 0, 0, time.UTC)
	var data domain.MetricStorageSnapshot
	for i := range 25 {
		for _, tier := range []string{"1d", "1h", "5m", "raw"} {
			data.History = append(data.History, domain.MetricStoragePoint{At: now.Add(-time.Duration(i) * time.Hour), Tier: tier, Bytes: int64(100 - i)})
		}
	}
	m := summarizeStorage(data, now)
	if m.Bytes != 400 || m.DailyBytes == nil || *m.DailyBytes != 96 || m.ForecastBytes == nil || *m.ForecastBytes != 3280 || m.Tiers[0].Tier != "raw" {
		t.Fatal("unexpected projection", m)
	}
	if summarizeStorage(data, now.Add(3*time.Hour)).ForecastBytes != nil {
		t.Fatal("stale sample projected")
	}
	data.History = append(data.History[:4], data.History[8:]...)
	if summarizeStorage(data, now).ForecastBytes != nil {
		t.Fatal("gap projected")
	}
	data.History = data.History[:3]
	if !summarizeStorage(data, now).Unavailable {
		t.Fatal("partial sample exposed")
	}
}
