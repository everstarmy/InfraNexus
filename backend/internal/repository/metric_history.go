package repository

import (
	"context"
	"fmt"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	apperr "infranexus/internal/core/errors"
	"infranexus/internal/domain"
)

var layers = []struct {
	tier, table, gauge string
	width              time.Duration
}{
	{"raw", "mon_fos_metric", "mon_gauge_metric", 0}, {"5m", "mon_fos_5m", "mon_gauge_5m", 5 * time.Minute}, {"1h", "mon_fos_1h", "mon_gauge_1h", time.Hour}, {"1d", "mon_fos_1d", "mon_gauge_1d", 24 * time.Hour},
}
var fields = map[string]string{"online_ports": "online_ports", "port_crc_errors": "crc_errors", "port_crc_delta": "crc_delta", "port_rx_rate": "rx_mbps", "fos_in_rate_raw": "rx_rate_raw", "fos_rx_power_raw": "rx_power_raw", "fos_tx_power_raw": "tx_power_raw"}

func (m *metrics) Read(ctx context.Context, q domain.MetricQuery) ([]domain.MetricBucket, error) {
	gauge := domain.GaugeSource(q.Key) != ""
	col, ok := fields[q.Key]
	if gauge {
		col, ok = "reading", true
	}
	if !ok {
		return nil, apperr.ErrParamInvalid
	}
	var table string
	var width int
	for _, l := range layers {
		if l.tier == q.Tier {
			table = l.table
			if gauge {
				table = l.gauge
			}
			width = int(l.width.Seconds())
		}
	}
	if table == "" {
		return nil, apperr.ErrParamInvalid
	}
	// All SQL identifiers below come from the closed lists above.
	stamp := "observed_at"
	projection := fmt.Sprintf(`observed_at AS time,%[1]s AS value,(%[1]s IS NOT NULL)::int AS count,%[1]s AS total,
 %[1]s AS low,%[1]s AS high,observed_at AS low_at,observed_at AS high_at,
 %[1]s AS first_value,%[1]s AS last_value,(%[1]s IS NOT NULL)::int AS coverage,period_seconds`, col)
	if width > 0 {
		stamp = "bucket"
		value := col + "_sum/nullif(" + col + "_n,0)"
		if col == "crc_delta" {
			value = col + "_sum"
		}
		projection = fmt.Sprintf(`bucket AS time,%[2]s AS value,%[1]s_n AS count,%[1]s_sum AS total,
 %[1]s_lo AS low,%[1]s_hi AS high,%[1]s_lo_at AS low_at,%[1]s_hi_at AS high_at,
 %[1]s_first AS first_value,%[1]s_last AS last_value,
 least(1.0,coalesce(%[1]s_span,0)::float8/%[3]d) AS coverage,%[3]d AS period_seconds`, col, value, width)
	}
	reset := "false"
	if col == "crc_errors" || col == "crc_delta" {
		reset = "counter_reset"
	}
	rows := []domain.MetricBucket{}
	db := m.db.WithContext(ctx).Table(table)
	if gauge {
		db = db.Where("metric_key=?", q.Key)
	}
	err := db.Select(projection+", discontinuity AS gap,"+reset+" AS reset").Where("device_id=? AND subject=? AND "+stamp+">=? AND "+stamp+"<? AND "+stamp+">=(SELECT cutoff FROM mon_metric_floor WHERE tier=?)", q.DeviceID, q.Subject, q.From, q.To, q.Tier).Order(stamp).Limit(10001).Find(&rows).Error
	return rows, err
}

// Timescale refresh procedures own their transactions. A revision guard
// keeps concurrent late arrivals pending until the next bottom-up refresh.
func (m *metrics) Refresh(ctx context.Context) error {
	db := m.db.WithContext(ctx)
	var dirty []struct {
		ID       uuid.UUID
		Bucket   time.Time
		Revision int64
	}
	if err := db.Raw("SELECT id,bucket,revision FROM mon_metric_pending ORDER BY bucket LIMIT 288").Scan(&dirty).Error; err != nil {
		return err
	}
	for len(dirty) > 0 {
		day := dirty[0].Bucket.UTC().Truncate(24 * time.Hour)
		end := 1
		for end < len(dirty) && dirty[end].Bucket.Before(day.AddDate(0, 0, 1)) {
			end++
		}
		for _, l := range layers[1:] {
			lo := dirty[0].Bucket.UTC().Truncate(l.width)
			hi := dirty[end-1].Bucket.UTC().Truncate(l.width).Add(l.width)
			for _, table := range []string{l.table, l.gauge} {
				if err := db.Exec("CALL public.refresh_continuous_aggregate('"+table+"'::regclass,?::timestamptz,?::timestamptz)", lo, hi).Error; err != nil {
					return fmt.Errorf("refresh %s: %w", table, err)
				}
			}
		}
		// One atomic acknowledgement per UTC day. Concurrent rewrites retain
		// their higher revision, even if they arrived during a parent refresh.
		pairs := make([][]any, 0, end)
		for _, item := range dirty[:end] {
			pairs = append(pairs, []any{item.ID, item.Revision})
		}
		if err := db.Exec("DELETE FROM mon_metric_pending WHERE (id,revision) IN ?", pairs).Error; err != nil {
			return err
		}
		dirty = dirty[end:]
	}
	return nil
}

// Moving the raw floor and retiring chunks share the writer's lock. Never
// discard a source window while any dependent refresh remains outstanding.
func (m *metrics) Retain(ctx context.Context, cutoffs map[string]time.Time, compressBefore time.Time) error {
	db := m.db.WithContext(ctx)
	if err := db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec("SELECT tier FROM mon_metric_floor ORDER BY tier FOR UPDATE").Error; err != nil {
			return err
		}
		var pending bool
		// All cutoffs are UTC day boundaries. Newer pending days keep all
		// their source layers and must not starve retention during ingestion.
		if err := tx.Raw("SELECT EXISTS(SELECT 1 FROM mon_metric_pending WHERE bucket < ?)", cutoffs["raw"]).Scan(&pending).Error; err != nil {
			return err
		}
		if pending {
			return apperr.ErrResourceConflict
		}
		for j, l := range layers {
			at := cutoffs[l.tier]
			if at.IsZero() || j > 0 && !at.Before(cutoffs[layers[j-1].tier]) {
				return apperr.ErrParamInvalid
			}
			var removed int64
			for _, table := range []string{l.table, l.gauge} {
				var count int64
				if err := tx.Raw("SELECT count(*) FROM public.drop_chunks('"+table+"'::regclass,older_than=>?::timestamptz)", at).Scan(&count).Error; err != nil {
					return fmt.Errorf("retire %s: %w", table, err)
				}
				removed += count
			}
			if err := tx.Exec("UPDATE mon_metric_floor SET cutoff=greatest(cutoff,?),cleaned_at=now(),removed_chunks=? WHERE tier=?", at, removed, l.tier).Error; err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		return err
	}
	if err := compressHistory(db, compressBefore, cutoffs["raw"]); err != nil {
		return fmt.Errorf("%w: %w", domain.ErrMetricCompression, err)
	}
	return nil
}

func compressHistory(db *gorm.DB, compressBefore, rawFloor time.Time) error {
	if err := db.Exec(`SELECT public.compress_chunk(format('%I.%I',chunk_schema,chunk_name)::regclass,if_not_compressed=>true)
 FROM timescaledb_information.chunks WHERE hypertable_schema=current_schema() AND hypertable_name IN ('mon_fos_metric','mon_gauge_metric')
 AND NOT is_compressed AND range_end<=? ORDER BY range_end LIMIT 4`, compressBefore).Error; err != nil {
		return err
	}
	// Never compress an aggregate that a late raw sample can still invalidate.
	// Resolve internal materialization names through the owning schema.
	return db.Exec(`SELECT public.compress_chunk(format('%I.%I',c.chunk_schema,c.chunk_name)::regclass,if_not_compressed=>true)
 FROM timescaledb_information.continuous_aggregates a
 JOIN timescaledb_information.chunks c ON c.hypertable_schema=a.materialization_hypertable_schema
 AND c.hypertable_name=a.materialization_hypertable_name
 WHERE a.view_schema=current_schema() AND a.view_name IN ('mon_fos_5m','mon_gauge_5m','mon_fos_1h','mon_gauge_1h','mon_fos_1d','mon_gauge_1d')
 AND NOT c.is_compressed AND c.range_end<=? ORDER BY c.range_end,c.chunk_name LIMIT 4`, rawFloor).Error
}
