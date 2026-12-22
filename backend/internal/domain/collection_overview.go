package domain

import (
	"context"
	"github.com/google/uuid"
	"time"
)

type OverviewQuery struct {
	IncludeBudget bool       `query:"-"`
	Size          int        `query:"size"`
	Minutes       int        `query:"minutes"`
	Page          int        `query:"page"`
	View          string     `query:"view"`
	Filter        string     `query:"filter"`
	Device        string     `query:"device"`
	Search        string     `query:"search"`
	Capability    Capability `query:"capability"`
	Node          string     `query:"node"`
}

const OverviewPageSize = 25

type CollectionOverview struct {
	MetricStorage   *MetricStorage   `json:"metric_storage,omitempty"`
	Capacity        *TaskCapacity    `json:"capacity,omitempty"`
	Center          *NodeRuntime     `json:"center"`
	Durations       DurationStats    `json:"durations"`
	CenterDurations DurationStats    `json:"center_durations"`
	CenterEnabled   bool             `json:"center_enabled"`
	At              time.Time        `json:"at"`
	From            time.Time        `json:"from"`
	Eligible        int              `json:"eligible"`
	Enabled         int              `json:"enabled"`
	Expected        int              `json:"expected"`
	Fresh           int              `json:"fresh"`
	Stale           int              `json:"stale"`
	Missing         int              `json:"missing"`
	Abnormal        int              `json:"abnormal"`
	States          map[string]int64 `json:"states"`
	Trend           []OverviewBucket `json:"trend"`
	Nodes           []OverviewNode   `json:"nodes"`
	Devices         []OverviewDevice `json:"devices"`
	Tasks           []OverviewTask   `json:"tasks"`
	Total           int64            `json:"total"`
	PageSize        int              `json:"page_size"`
}
type OverviewBucket struct {
	At        time.Time `json:"at"`
	Succeeded int64     `json:"succeeded"`
	Failed    int64     `json:"failed"`
}
type OverviewNode struct {
	Runtime      *NodeRuntime  `json:"runtime"`
	Queue        []QueuePoint  `json:"queue"`
	PerMinute    *float64      `json:"per_minute"`
	DrainSeconds *int64        `json:"drain_seconds"`
	Durations    DurationStats `json:"durations"`
	ID           uuid.UUID     `json:"id"`
	Name         string        `json:"name"`
	Group        string        `json:"group"`
	Online       bool          `json:"online"`
	Heartbeat    *time.Time    `json:"heartbeat"`
	Depth        int64         `json:"depth"`
	Delta        *int64        `json:"delta"`
	Since        *time.Time    `json:"since"`
	Devices      int           `json:"devices"`
}
type OverviewDevice struct {
	ID       uuid.UUID       `json:"id"`
	Asset    string          `json:"asset"`
	Category string          `json:"category"`
	Model    string          `json:"model"`
	Node     string          `json:"node"`
	NodeID   uuid.UUID       `json:"node_id"`
	Enabled  bool            `json:"enabled"`
	Status   string          `json:"status"`
	Block    string          `json:"block"`
	Checks   []OverviewCheck `json:"checks"`
}
type OverviewCheck struct {
	DeviceID   uuid.UUID  `json:"-"`
	Capability Capability `json:"capability"`
	Sample     *time.Time `json:"sample"`
	Attempt    *time.Time `json:"attempt"`
	State      string     `json:"state"`
	Reason     string     `json:"reason"`
	Interval   int        `json:"interval"`
	Freshness  string     `json:"freshness"`
}
type OverviewTask struct {
	DurationMS *int64     `json:"duration_ms"`
	ID         uuid.UUID  `json:"id"`
	DeviceID   uuid.UUID  `json:"device_id"`
	Asset      string     `json:"asset"`
	Category   string     `json:"category"`
	Node       string     `json:"node"`
	Capability Capability `json:"capability"`
	State      string     `json:"state"`
	Reason     string     `json:"reason"`
	Manual     bool       `json:"manual"`
	Queued     time.Time  `json:"queued"`
	Started    *time.Time `json:"started"`
	Finished   *time.Time `json:"finished"`
}
type OverviewCount struct {
	State  string
	Bucket int
	N      int64
}
type OverviewSnapshot struct {
	Capacity        *TaskCapacity
	CapacityHistory []CapacityPoint
	AlertPolicy     AlertPolicy
	CenterID        uuid.UUID
	Rates           []PlatformRateSample
	Samples         []NodeSample
	Durations       []DurationStats
	Devices         []CollectionDevice
	Checks          []OverviewCheck
	Policies        []PollPolicy
	Satellites      []SatelliteNode
	Counts          []OverviewCount
	Tasks           []OverviewTask
	Total           int64
}
type CollectionOverviewRepository interface {
	Snapshot(context.Context, OverviewQuery, time.Time, time.Time) (OverviewSnapshot, error)
}
type CollectionOverviewService interface {
	Overview(context.Context, OverviewQuery) (CollectionOverview, error)
}
