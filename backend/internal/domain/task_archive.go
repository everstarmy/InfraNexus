package domain

import (
	"context"
	"time"
)

type ArchiveRun struct {
	Scanned, Moved, Removed int64
}
type TaskArchiveRepository interface {
	Maintain(context.Context, time.Time, bool, int, int) (ArchiveRun, error)
}
type CapacityPoint struct {
	At            time.Time `json:"at"`
	DatabaseBytes int64     `json:"database_bytes"`
	HotBytes      int64     `json:"hot_bytes"`
	ArchiveBytes  int64     `json:"archive_bytes"`
	IndexBytes    int64     `json:"index_bytes"`
}
type ArchiveDay struct {
	Day       string     `json:"day"`
	Moved     int64      `json:"moved"`
	Failures  int64      `json:"failures"`
	RemovedAt *time.Time `json:"removed_at"`
}

type TaskCapacity struct {
	Recent []ArchiveDay `gorm:"-" json:"recent"`

	CapacityPoint
	BudgetBytes   int64      `json:"budget_bytes"`
	DailyBytes    *int64     `json:"daily_bytes"`
	ForecastBytes *int64     `json:"forecast_bytes"`
	DaysLeft      *float64   `json:"days_left"`
	Days          int        `json:"days"`
	Enabled       bool       `json:"enabled"`
	Archived      int64      `json:"archived"`
	Expired       int64      `json:"expired"`
	LastMove      *time.Time `json:"last_move"`
	LastCleanup   *time.Time `json:"last_cleanup"`
}
