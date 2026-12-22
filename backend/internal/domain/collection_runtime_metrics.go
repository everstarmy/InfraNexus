package domain

import (
	"time"

	"github.com/google/uuid"
)

// NodeRuntime describes the collector process, not all processes on the host.
type NodeRuntime struct {
	CPU        *float64  `json:"cpu_percent"`
	Heap       int64     `json:"heap_bytes"`
	Goroutines int       `json:"goroutines"`
	Free       *int64    `json:"free_bytes"`
	Lag        int64     `json:"lag_ms"`
	Skipped    int64     `json:"skipped"`
	Merged     int64     `json:"merged"`
	Since      time.Time `json:"since"`
	At         time.Time `json:"at"`
}
type QueuePoint struct {
	At    time.Time `json:"at"`
	Depth int64     `json:"depth"`
}
type NodeSample struct {
	NodeID      uuid.UUID
	QueuePoint  `gorm:"embedded"`
	NodeRuntime `json:"-" gorm:"embedded;embeddedPrefix:run_"`
}
type DurationStats struct {
	Node   string `json:"-"`
	Count  int64  `json:"count"`
	P50    int64  `json:"p50_ms"`
	P95    int64  `json:"p95_ms"`
	P99    int64  `json:"p99_ms"`
	Fast   int64  `json:"under_second"`
	Normal int64  `json:"under_five"`
	Slow   int64  `json:"under_thirty"`
	Long   int64  `json:"over_thirty"`
}
