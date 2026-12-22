CREATE TABLE mon_hardware_history (
 id uuid PRIMARY KEY,
 device_id uuid NOT NULL REFERENCES ast_device(id),
 version bigint NOT NULL CHECK(version>0),
 task_id uuid NOT NULL UNIQUE,
 source text NOT NULL,
 observed_at timestamptz NOT NULL,
 last_seen_at timestamptz NOT NULL CHECK(last_seen_at>=observed_at),
 parts jsonb NOT NULL,
 reviewed_at timestamptz,
 reviewer uuid,
 request_id text,
 note text,
 action_id uuid REFERENCES ast_asset_action(id),
 UNIQUE(device_id,version)
);
CREATE INDEX mon_hardware_at ON mon_hardware_history(device_id,observed_at DESC);
