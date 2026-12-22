package repository

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"gorm.io/gorm"

	"infranexus/internal/domain"
)

// Resolve the physical materialization through its owning schema. Measuring
// relations is deliberately confined to the hourly worker, never a page load.
const metricFootprint = `
WITH sources(tier,rel) AS (
 SELECT 'raw','mon_fos_metric'::regclass UNION ALL SELECT 'raw','mon_gauge_metric'::regclass
 UNION ALL
 SELECT right(view_name,2),format('%I.%I',materialization_hypertable_schema,materialization_hypertable_name)::regclass
 FROM timescaledb_information.continuous_aggregates WHERE view_schema=current_schema()
 AND view_name IN ('mon_fos_5m','mon_fos_1h','mon_fos_1d','mon_gauge_5m','mon_gauge_1h','mon_gauge_1d')
)
INSERT INTO mon_metric_storage(at,tier,bytes,chunks,compressed,before_bytes,after_bytes)
SELECT ?,tier,sum(public.hypertable_size(rel)),coalesce(sum(total_chunks),0),coalesce(sum(number_compressed_chunks),0),
 coalesce(sum(before_compression_total_bytes),0),coalesce(sum(after_compression_total_bytes),0)
FROM sources LEFT JOIN LATERAL public.hypertable_compression_stats(rel) ON true
GROUP BY tier HAVING count(*)=2`

func (m *metrics) SampleStorage(ctx context.Context, at time.Time) error {
	hour := at.UTC().Truncate(time.Hour)
	return m.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var exists bool
		if err := tx.Raw("SELECT EXISTS(SELECT FROM mon_metric_storage WHERE at=?)", hour).Scan(&exists).Error; err != nil || exists {
			return err
		}
		res := tx.Exec(metricFootprint, hour)
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected != int64(len(layers)) {
			return errors.New("incomplete metric storage sample")
		}
		return tx.Exec("DELETE FROM mon_metric_storage WHERE at<?", hour.AddDate(0, 0, -90)).Error
	})
}

func (m *metrics) RecordMaintenance(ctx context.Context, r domain.MetricMaintenance) error {
	return m.db.WithContext(ctx).Exec(`INSERT INTO mon_metric_maintenance AS prior
 (checked_at,pending,oldest,refresh_failed,maintenance_at,maintenance_failed,sample_failed,failure_stage)
 SELECT ?,count(*),min(bucket),?,?,?,?,? FROM mon_metric_pending
 ON CONFLICT(singleton) DO UPDATE SET checked_at=excluded.checked_at,pending=excluded.pending,oldest=excluded.oldest,
 refresh_failed=excluded.refresh_failed,sample_failed=excluded.sample_failed,
 failure_stage=CASE WHEN excluded.maintenance_at IS NULL THEN prior.failure_stage ELSE excluded.failure_stage END,
 maintenance_at=coalesce(excluded.maintenance_at,prior.maintenance_at),
 maintenance_failed=CASE WHEN excluded.maintenance_at IS NULL THEN prior.maintenance_failed ELSE excluded.maintenance_failed END
 WHERE prior.checked_at<=excluded.checked_at`, r.CheckedAt, r.RefreshFailed, r.MaintenanceAt, r.MaintenanceFailed, r.SampleFailed, r.FailureStage).Error
}

func (m *metrics) StorageSnapshot(ctx context.Context, at time.Time) (domain.MetricStorageSnapshot, error) {
	var out domain.MetricStorageSnapshot
	err := m.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Table("mon_metric_maintenance").Take(&out.MetricMaintenance).Error; err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}
		if err := tx.Raw("SELECT tier,nullif(cutoff,'epoch'::timestamptz) cutoff,cleaned_at,removed_chunks FROM mon_metric_floor").Scan(&out.Floors).Error; err != nil {
			return err
		}
		return tx.Table("mon_metric_storage").Where("at<=?", at).Order("at DESC,tier").Limit(169 * len(layers)).Find(&out.History).Error
	}, &sql.TxOptions{ReadOnly: true, Isolation: sql.LevelRepeatableRead})
	return out, err
}
