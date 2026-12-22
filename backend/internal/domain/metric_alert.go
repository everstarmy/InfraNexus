package domain

import "errors"

// Storage belongs to the center. Satellite group overrides cannot change it.
type StorageRules struct {
	BudgetMiB  int64 `json:"budget_mib"`
	WarnPct    int   `json:"warn_pct"`
	ClearPct   int   `json:"clear_pct"`
	Days       int   `json:"days"`
	BacklogMin int   `json:"backlog_min"`
	SilenceMin int   `json:"silence_min"`
}

func DefaultStorageRules() StorageRules {
	return StorageRules{WarnPct: 90, ClearPct: 85, Days: 30, BacklogMin: 5, SilenceMin: 3}
}

const (
	PlatformCapacity = "platform.metric_capacity"
	PlatformRefresh  = "platform.metric_refresh"
	PlatformCompress = "platform.metric_compression"
	PlatformCleanup  = "platform.metric_cleanup"
	PlatformSampling = "platform.metric_sampling"

	MetricCompression = "compression"
	MetricCleanup     = "cleanup"
	MetricDeferred    = "deferred"
)

var ErrMetricCompression = errors.New("metric chunk compression failed")
