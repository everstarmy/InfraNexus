package bootstrap

import (
	"fmt"
	"strings"

	"gorm.io/gorm"
)

const metricSetup = `
ALTER TABLE mon_fos_metric
 ADD COLUMN period_seconds integer NOT NULL DEFAULT 60,
 ADD COLUMN crc_delta double precision,
 ADD COLUMN counter_reset boolean NOT NULL DEFAULT false,
 ADD COLUMN discontinuity boolean NOT NULL DEFAULT false;
CREATE TABLE mon_metric_pending(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket timestamptz NOT NULL UNIQUE, revision bigint NOT NULL DEFAULT 1
);
CREATE TABLE mon_metric_floor(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tier text NOT NULL UNIQUE, cutoff timestamptz NOT NULL
);
INSERT INTO mon_metric_floor(tier,cutoff)
 SELECT tier,'epoch'::timestamptz FROM unnest(ARRAY['raw','5m','1h','1d']) tier;
WITH history AS (
 SELECT id,observed_at,crc_errors,period_seconds,
 lag(observed_at) OVER series AS prior_at,lag(crc_errors) OVER series AS prior_crc
 FROM mon_fos_metric WINDOW series AS(PARTITION BY device_id,subject ORDER BY observed_at)
)
UPDATE mon_fos_metric m SET
 crc_delta=CASE WHEN h.observed_at-h.prior_at<=make_interval(secs=>h.period_seconds*1.5) AND h.crc_errors>=h.prior_crc THEN h.crc_errors-h.prior_crc END,
 counter_reset=coalesce(h.crc_errors<h.prior_crc,false),
 discontinuity=coalesce(h.observed_at-h.prior_at>make_interval(secs=>h.period_seconds*1.5),false)
 FROM history h WHERE h.id=m.id AND h.observed_at=m.observed_at;
INSERT INTO mon_metric_pending(bucket)
 SELECT DISTINCT public.time_bucket(interval '5 minutes',observed_at) FROM mon_fos_metric;
ALTER TABLE mon_fos_metric SET(timescaledb.compress, timescaledb.compress_segmentby='device_id,subject',timescaledb.compress_orderby='observed_at DESC');
`

// Generate the wide projection only from fixed identifiers. Retaining sums
// and counts allows each parent to weight its children by actual samples.
func metricRollups(tx *gorm.DB) error {
	if err := tx.Exec(metricSetup).Error; err != nil {
		return err
	}
	return createRollups(tx, false)
}

func createRollups(tx *gorm.DB, gauge bool) error {
	prefix := "mon_fos_"
	columns := []string{"online_ports", "crc_errors", "crc_delta", "rx_mbps", "rx_rate_raw", "rx_power_raw", "tx_power_raw"}
	dimension := "bool_or(counter_reset) counter_reset"
	group := "1,2,3"
	if gauge {
		prefix = "mon_gauge_"
		columns = []string{"reading"}
		dimension = "metric_key"
		group = "1,2,3,4"
	}
	source, stamp := prefix+"metric", "observed_at"
	for _, tier := range []struct {
		name, width string
		days        int
	}{{prefix + "5m", "5 minutes", 1}, {prefix + "1h", "1 hour", 7}, {prefix + "1d", "1 day", 30}} {
		parts := []string{"device_id", "subject", dimension, "bool_or(discontinuity) discontinuity"}
		for _, col := range columns {
			var expr string
			if stamp == "observed_at" {
				expr = fmt.Sprintf(`count(%[1]s) AS %[1]s_n,sum(%[1]s) AS %[1]s_sum,
 min(%[1]s) AS %[1]s_lo,max(%[1]s) AS %[1]s_hi,
 public.first(observed_at,%[1]s) FILTER(WHERE %[1]s IS NOT NULL) AS %[1]s_lo_at,
 public.last(observed_at,%[1]s) FILTER(WHERE %[1]s IS NOT NULL) AS %[1]s_hi_at,
 public.first(%[1]s,observed_at) FILTER(WHERE %[1]s IS NOT NULL) AS %[1]s_first,
 public.last(%[1]s,observed_at) FILTER(WHERE %[1]s IS NOT NULL) AS %[1]s_last,
 sum(period_seconds) FILTER(WHERE %[1]s IS NOT NULL) AS %[1]s_span`, col)
			} else {
				expr = fmt.Sprintf(`sum(%[1]s_n)::bigint AS %[1]s_n,sum(%[1]s_sum) AS %[1]s_sum,
 min(%[1]s_lo) AS %[1]s_lo,max(%[1]s_hi) AS %[1]s_hi,
 public.first(%[1]s_lo_at,%[1]s_lo) FILTER(WHERE %[1]s_n>0) AS %[1]s_lo_at,
 public.last(%[1]s_hi_at,%[1]s_hi) FILTER(WHERE %[1]s_n>0) AS %[1]s_hi_at,
 public.first(%[1]s_first,bucket) FILTER(WHERE %[1]s_n>0) AS %[1]s_first,
 public.last(%[1]s_last,bucket) FILTER(WHERE %[1]s_n>0) AS %[1]s_last,
 sum(%[1]s_span)::bigint AS %[1]s_span`, col)
			}
			parts = append(parts, expr)
		}
		sql := fmt.Sprintf(`CREATE MATERIALIZED VIEW %s WITH (timescaledb.continuous,timescaledb.materialized_only=true) AS
 SELECT public.time_bucket(interval '%s',%s) AS bucket,%s FROM %s GROUP BY %s WITH NO DATA`, tier.name, tier.width, stamp, strings.Join(parts, ","), source, group)
		if err := tx.Exec(sql).Error; err != nil {
			return err
		}

		if err := tx.Exec(`SELECT public.set_chunk_time_interval(format('%I.%I',materialization_hypertable_schema,materialization_hypertable_name)::regclass,make_interval(days=>?)) FROM timescaledb_information.continuous_aggregates WHERE view_schema=current_schema() AND view_name=?`, tier.days, tier.name).Error; err != nil {
			return err
		}
		source, stamp = tier.name, "bucket"
	}
	return nil
}
