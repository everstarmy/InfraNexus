package domain

import (
	"context"
	"math"
	"strings"
	"time"

	"github.com/google/uuid"
)

type FOSPoint struct {
	PeriodSeconds        int
	ID, DeviceID, TaskID uuid.UUID
	ObservedAt           time.Time
	Subject              string
	OnlinePorts          *float64
	CRCErrors            *float64 `gorm:"column:crc_errors"`
	RxMbps               *float64
	RxRateRaw            *float64
	RxPowerRaw           *float64
	TxPowerRaw           *float64
}
type MetricRepository interface {
	SampleStorage(context.Context, time.Time) error
	RecordMaintenance(context.Context, MetricMaintenance) error
	StorageSnapshot(context.Context, time.Time) (MetricStorageSnapshot, error)
	Refresh(context.Context) error
	Retain(context.Context, map[string]time.Time, time.Time) error
	Read(context.Context, MetricQuery) ([]MetricBucket, error)
	WriteFOS(context.Context, PollRecord, EquipmentObservation) error
	FOSRange(context.Context, uuid.UUID, string, time.Time, time.Time) ([]FOSPoint, error)
}

type MetricRetention struct {
	RawDays        int `mapstructure:"raw_days"`
	FiveMinuteDays int `mapstructure:"five_minute_days"`
	HourlyDays     int `mapstructure:"hourly_days"`
	DailyDays      int `mapstructure:"daily_days"`
	CompressDays   int `mapstructure:"compress_days"`
}
type MetricQuery struct {
	DeviceID           uuid.UUID
	Subject, Key, Tier string
	From, To           time.Time
}
type MetricBucket struct {
	Time          time.Time  `json:"time"`
	Value         *float64   `json:"value"`
	Count         int64      `json:"count"`
	Total         *float64   `json:"sum"`
	Low           *float64   `json:"min"`
	High          *float64   `json:"max"`
	LowAt         *time.Time `json:"min_at"`
	HighAt        *time.Time `json:"max_at"`
	FirstValue    *float64   `json:"first"`
	LastValue     *float64   `json:"last"`
	Coverage      float64    `json:"coverage"`
	Reset         bool       `json:"reset"`
	Gap           bool       `json:"gap"`
	PeriodSeconds int        `json:"period_seconds"`
}
type MetricSeries struct {
	Enabled bool           `json:"enabled"`
	Tier    string         `json:"tier"`
	From    time.Time      `json:"from"`
	To      time.Time      `json:"to"`
	Points  []MetricBucket `json:"points"`
}
type MetricService interface {
	Storage(context.Context, time.Time) *MetricStorage
	Series(context.Context, MetricQuery) (MetricSeries, error)
	Run(context.Context)
}

// GaugeSource binds each reading to its native adapter and unit contract.
func GaugeSource(key string) string {
	switch key {
	case "inlet_temperature", "temperature", "system_power", "fan_speed":
		return "h3c.redfish"
	case "pool_free_bytes":
		return "huawei.oceanstor"
	}
	return ""
}

// ValidGaugeSample checks the same contract before accepting an upload and
// before storing its series, including when historical storage is disabled.
func ValidGaugeSample(o EquipmentObservation) bool {
	if o.Source == "" || o.Metrics == nil || len(*o.Metrics) == 0 || o.ObservedAt.IsZero() {
		return false
	}
	seen := make(map[[2]string]bool, len(*o.Metrics))
	for _, v := range *o.Metrics {
		pair := [2]string{v.Key, v.Subject}
		if seen[pair] || GaugeSource(v.Key) != o.Source || strings.TrimSpace(v.Subject) == "" || len(v.Subject) > 256 || strings.ContainsAny(v.Subject, "\x00\r\n") {
			return false
		}
		if math.IsNaN(v.Value) || math.IsInf(v.Value, 0) || v.ObservedAt != nil && !v.ObservedAt.Equal(o.ObservedAt) {
			return false
		}
		if v.Key == "system_power" && v.Subject != "device" {
			return false
		}
		if v.Value < 0 && v.Key != "temperature" && v.Key != "inlet_temperature" {
			return false
		}
		seen[pair] = true
	}
	return true
}
