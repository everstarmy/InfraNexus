-- Gauges have independent series, even when two sensors share a member ID.
CREATE TABLE mon_gauge_metric (
 id uuid NOT NULL,
 observed_at timestamptz NOT NULL,
 device_id uuid NOT NULL,
 task_id uuid NOT NULL,
 subject text NOT NULL CHECK(length(subject) BETWEEN 1 AND 256),
 metric_key text NOT NULL CHECK(metric_key IN ('inlet_temperature','temperature','fan_speed','system_power','pool_free_bytes')),
 reading double precision NOT NULL,
 period_seconds integer NOT NULL CHECK(period_seconds BETWEEN 1 AND 604800),
 discontinuity boolean NOT NULL DEFAULT false,
 PRIMARY KEY(id,observed_at),
 UNIQUE(device_id,metric_key,subject,observed_at)
);
SELECT public.create_hypertable('mon_gauge_metric'::regclass,'observed_at'::name,chunk_time_interval=>INTERVAL '1 day');
ALTER TABLE mon_gauge_metric SET(timescaledb.compress,timescaledb.compress_segmentby='device_id,metric_key,subject',timescaledb.compress_orderby='observed_at DESC');
