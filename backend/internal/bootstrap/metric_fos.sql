-- Opt-in TimescaleDB schema. Null readings remain distinct from zero.
CREATE TABLE mon_fos_metric (
 id uuid NOT NULL,
 observed_at timestamptz NOT NULL,
 device_id uuid NOT NULL,
 task_id uuid NOT NULL,
 subject text NOT NULL CHECK(length(subject) BETWEEN 1 AND 256),
 online_ports double precision CHECK(online_ports>=0),
 crc_errors double precision CHECK(crc_errors>=0),
 rx_mbps double precision CHECK(rx_mbps>=0),
 rx_rate_raw double precision,
 rx_power_raw double precision,
 tx_power_raw double precision,
 PRIMARY KEY (id,observed_at),
 UNIQUE(device_id,subject,observed_at),
 CHECK(rx_mbps IS NULL OR rx_rate_raw IS NULL)
);
SELECT public.create_hypertable('mon_fos_metric'::regclass, 'observed_at'::name, chunk_time_interval=>INTERVAL '1 day');
