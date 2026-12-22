package repository

import (
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
	apperr "infranexus/internal/core/errors"
	"infranexus/internal/domain"
)

type gaugePoint struct {
	ID, DeviceID, TaskID uuid.UUID
	ObservedAt           time.Time
	Subject, MetricKey   string
	Reading              float64
	PeriodSeconds        int
}

// Called inside the poll transaction after locking the binding and device.
func writeGauges(tx *gorm.DB, t domain.PollRecord, obs domain.EquipmentObservation) error {
	if !domain.ValidGaugeSample(obs) || t.PeriodSeconds < 1 {
		return apperr.ErrParamInvalid
	}
	points := make([]gaugePoint, 0, len(*obs.Metrics))
	for _, v := range *obs.Metrics {
		points = append(points, gaugePoint{ID: uuid.New(), DeviceID: t.DeviceID, TaskID: t.ID, ObservedAt: obs.ObservedAt.UTC(), PeriodSeconds: t.PeriodSeconds, MetricKey: v.Key, Subject: v.Subject, Reading: v.Value})
	}
	var cutoff time.Time
	if err := tx.Raw("SELECT cutoff FROM mon_metric_floor WHERE tier='raw' FOR SHARE").Scan(&cutoff).Error; err != nil {
		return err
	}
	if obs.ObservedAt.Before(cutoff) {
		return apperr.ErrResourceConflict
	}
	res := tx.Table("mon_gauge_metric").Clauses(clause.OnConflict{DoNothing: true}).CreateInBatches(&points, 500)
	if res.Error != nil || res.RowsAffected == 0 {
		return res.Error
	}
	return tx.Exec(repairGaugeContinuity, t.DeviceID, obs.ObservedAt, t.ID).Error
}

// A late reading can close a gap in the next bucket. Refresh both buckets.
const repairGaugeContinuity = `
WITH added AS (
 SELECT * FROM mon_gauge_metric WHERE device_id=? AND observed_at=? AND task_id=?
), affected AS (
 SELECT * FROM added UNION ALL
 SELECT s.* FROM added a CROSS JOIN LATERAL (
 SELECT m.* FROM mon_gauge_metric m WHERE m.device_id=a.device_id AND m.metric_key=a.metric_key AND m.subject=a.subject AND m.observed_at>a.observed_at ORDER BY observed_at LIMIT 1) s
), adjacent AS (
 SELECT a.id,a.observed_at,a.observed_at-p.observed_at>make_interval(secs=>greatest(a.period_seconds,p.period_seconds)*1.5) AS missing
 FROM affected a LEFT JOIN LATERAL (
 SELECT m.observed_at,m.period_seconds FROM mon_gauge_metric m WHERE m.device_id=a.device_id AND m.metric_key=a.metric_key AND m.subject=a.subject AND m.observed_at<a.observed_at ORDER BY observed_at DESC LIMIT 1) p ON true
), repaired AS (
 UPDATE mon_gauge_metric m SET discontinuity=coalesce(a.missing,false)
 FROM adjacent a WHERE m.observed_at=a.observed_at AND m.id=a.id RETURNING m.observed_at
)
INSERT INTO mon_metric_pending(bucket)
 SELECT DISTINCT public.time_bucket(interval '5 minutes',observed_at) FROM repaired ORDER BY 1
 ON CONFLICT(bucket) DO UPDATE SET revision=mon_metric_pending.revision+1`
