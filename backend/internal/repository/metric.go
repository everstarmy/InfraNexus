package repository

import (
	"context"
	"math"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	apperr "infranexus/internal/core/errors"
	"infranexus/internal/domain"
)

type metrics struct{ db *gorm.DB }

func NewMetricRepository(db *gorm.DB) domain.MetricRepository { return &metrics{db} }

func (m *metrics) WriteFOS(ctx context.Context, t domain.PollRecord, obs domain.EquipmentObservation) error {
	if t.DeviceID == uuid.Nil || t.ID == uuid.Nil || t.Capability != domain.Performance || obs.ObservedAt.IsZero() {
		return apperr.ErrParamInvalid
	}
	if obs.Metrics == nil || len(*obs.Metrics) == 0 {
		return nil
	}
	if t.PeriodSeconds <= 0 {
		t.PeriodSeconds = 60
	}
	index := map[string]int{}
	var points []domain.FOSPoint
	for _, v := range *obs.Metrics {
		if strings.TrimSpace(v.Subject) == "" || len(v.Subject) > 256 || math.IsNaN(v.Value) || math.IsInf(v.Value, 0) || v.ObservedAt != nil && !v.ObservedAt.Equal(obs.ObservedAt) {
			return apperr.ErrParamInvalid
		}
		j, exists := index[v.Subject]
		if !exists {
			j = len(points)
			index[v.Subject] = j
			points = append(points, domain.FOSPoint{PeriodSeconds: t.PeriodSeconds, ID: uuid.New(), DeviceID: t.DeviceID, TaskID: t.ID, Subject: v.Subject, ObservedAt: obs.ObservedAt.UTC()})
		}
		p := &points[j]
		var dst **float64
		switch v.Key {
		case "port_crc_errors":
			dst = &p.CRCErrors
		case "port_rx_rate":
			dst = &p.RxMbps
		case "online_ports":
			dst = &p.OnlinePorts
		case "fos_in_rate_raw":
			dst = &p.RxRateRaw
		case "fos_rx_power_raw":
			dst = &p.RxPowerRaw
		case "fos_tx_power_raw":
			dst = &p.TxPowerRaw
		default:
			return apperr.ErrParamInvalid
		}
		if *dst != nil {
			return apperr.ErrParamInvalid
		}
		*dst = &v.Value
	}
	return m.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var cutoff time.Time
		if err := tx.Raw("SELECT cutoff FROM mon_metric_floor WHERE tier='raw' FOR SHARE").Scan(&cutoff).Error; err != nil {
			return err
		}
		if obs.ObservedAt.Before(cutoff) {
			return apperr.ErrResourceConflict
		}
		res := tx.Table("mon_fos_metric").Clauses(clause.OnConflict{Columns: []clause.Column{{Name: "device_id"}, {Name: "subject"}, {Name: "observed_at"}}, DoNothing: true}).CreateInBatches(&points, 500)
		if res.Error != nil || res.RowsAffected == 0 {
			return res.Error
		}
		return tx.Exec(repairContinuity, t.DeviceID, obs.ObservedAt, t.ID).Error
	})
}
func (m *metrics) FOSRange(ctx context.Context, device uuid.UUID, subject string, from, to time.Time) ([]domain.FOSPoint, error) {
	if device == uuid.Nil || subject == "" || !from.Before(to) || to.Sub(from) > 30*24*time.Hour {
		return nil, apperr.ErrParamInvalid
	}
	var rows []domain.FOSPoint
	err := m.db.WithContext(ctx).Table("mon_fos_metric").Where("device_id=? AND subject=? AND observed_at>=? AND observed_at<?", device, subject, from, to).Order("observed_at").Find(&rows).Error
	return rows, err
}

// An out-of-order insert can change the increment at exactly two positions:
// the inserted row and its immediate successor in the same series.
const repairContinuity = `
WITH added AS (
 SELECT * FROM mon_fos_metric WHERE device_id=? AND observed_at=? AND task_id=?
), affected AS (
 SELECT * FROM added UNION ALL
 SELECT s.* FROM added a CROSS JOIN LATERAL (
 SELECT m.* FROM mon_fos_metric m WHERE m.device_id=a.device_id AND m.subject=a.subject AND m.observed_at>a.observed_at ORDER BY observed_at LIMIT 1) s
), adjacent AS (
 SELECT a.*,p.crc_errors prior_crc,
 a.observed_at-p.observed_at>make_interval(secs=>greatest(a.period_seconds,p.period_seconds)*1.5) AS missing
 FROM affected a LEFT JOIN LATERAL (
 SELECT m.* FROM mon_fos_metric m WHERE m.device_id=a.device_id AND m.subject=a.subject AND m.observed_at<a.observed_at ORDER BY observed_at DESC LIMIT 1) p ON true
), repaired AS (
 UPDATE mon_fos_metric m SET
 crc_delta=CASE WHEN NOT a.missing AND a.crc_errors>=a.prior_crc THEN a.crc_errors-a.prior_crc END,
 counter_reset=coalesce(a.crc_errors<a.prior_crc,false),discontinuity=coalesce(a.missing,false)
 FROM adjacent a WHERE m.observed_at=a.observed_at AND m.id=a.id RETURNING m.observed_at
)
INSERT INTO mon_metric_pending(bucket)
 SELECT DISTINCT public.time_bucket(interval '5 minutes',observed_at) FROM repaired ORDER BY 1
 ON CONFLICT(bucket) DO UPDATE SET revision=mon_metric_pending.revision+1`
