CREATE TABLE mon_observed_config (
 id uuid PRIMARY KEY,
 device_id uuid NOT NULL REFERENCES ast_device(id),
 version bigint NOT NULL CHECK(version>0),
 previous_id uuid REFERENCES mon_observed_config(id),
 task_id uuid NOT NULL UNIQUE,
 observed_at timestamptz NOT NULL,
 last_seen_at timestamptz NOT NULL CHECK(last_seen_at>=observed_at),
 source text NOT NULL,
 digest text NOT NULL,
 snapshot jsonb NOT NULL,
 UNIQUE(device_id,version)
);
CREATE INDEX mon_observed_config_at ON mon_observed_config(device_id,observed_at DESC);
