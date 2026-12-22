package service

import (
	"infranexus/internal/config"
	"infranexus/internal/domain"
	"testing"
	"time"
)

func TestTaskArchiveForecast(t *testing.T) {
	at := time.Now().UTC().Truncate(time.Hour)
	cfg := &config.Config{}
	cfg.Collection.DatabaseBudgetGiB = 10
	data := domain.OverviewSnapshot{Capacity: &domain.TaskCapacity{}}
	for i := range 25 {
		data.CapacityHistory = append(data.CapacityHistory, domain.CapacityPoint{At: at.Add(-time.Duration(i) * time.Hour), DatabaseBytes: 5<<30 - int64(i)*(1<<20)})
	}
	got := forecastCapacity(data, at, cfg)
	if got.DaysLeft == nil || *got.DailyBytes != 24<<20 || *got.ForecastBytes != 5<<30+720<<20 || *got.DaysLeft < 213 || *got.DaysLeft > 214 {
		t.Fatal("forecast", got)
	}
	data.CapacityHistory = append(data.CapacityHistory[:8], data.CapacityHistory[9:]...)
	if forecastCapacity(data, at, cfg).ForecastBytes != nil {
		t.Fatal("discontinuous history")
	}
}
