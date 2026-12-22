package domain

import "time"

// Compression counters describe compressed chunks only. Bytes includes all
// chunks and indexes, including those still open to late arrivals.
type MetricStoragePoint struct {
	At          time.Time `json:"at"`
	Tier        string    `json:"tier"`
	Bytes       int64     `json:"bytes"`
	Chunks      int64     `json:"chunks"`
	Compressed  int64     `json:"compressed"`
	BeforeBytes int64     `json:"before_bytes"`
	AfterBytes  int64     `json:"after_bytes"`
}
type MetricFloor struct {
	Tier          string     `json:"tier"`
	Cutoff        *time.Time `json:"cutoff"`
	CleanedAt     *time.Time `json:"cleaned_at"`
	RemovedChunks int64      `json:"removed_chunks"`
}
type MetricStorageTier struct {
	MetricStoragePoint
	Cutoff        *time.Time `json:"cutoff"`
	RemovedChunks int64      `json:"removed_chunks"`
}
type MetricMaintenance struct {
	FailureStage      string     `json:"failure_stage"`
	CheckedAt         *time.Time `json:"checked_at"`
	Pending           int64      `json:"pending"`
	Oldest            *time.Time `json:"oldest"`
	RefreshFailed     bool       `json:"refresh_failed"`
	MaintenanceAt     *time.Time `json:"maintenance_at"`
	MaintenanceFailed bool       `json:"maintenance_failed"`
	SampleFailed      bool       `json:"sample_failed"`
}
type MetricStorageSnapshot struct {
	MetricMaintenance
	History []MetricStoragePoint
	Floors  []MetricFloor
}
type MetricStorage struct {
	MetricMaintenance
	Unavailable   bool                `json:"unavailable"`
	CleanedAt     *time.Time          `json:"cleaned_at"`
	Tiers         []MetricStorageTier `json:"tiers"`
	Bytes         int64               `json:"bytes"`
	DailyBytes    *int64              `json:"daily_bytes"`
	ForecastBytes *int64              `json:"forecast_bytes"`
}
