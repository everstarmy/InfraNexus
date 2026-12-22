CREATE TABLE mon_config_change (
    id uuid PRIMARY KEY,
    actor_id uuid NOT NULL,
    subject_id uuid NOT NULL,
    operation text NOT NULL CHECK (operation IN ('model','endpoint')),
    version bigint NOT NULL CHECK (version>0),
    created_at timestamptz NOT NULL DEFAULT now(),
    snapshot jsonb NOT NULL,
    UNIQUE (operation,subject_id,version)
);
-- One default collection path per physical device. Historical and shared
-- links remain valid; future per-capability overrides get their own relation.
ALTER TABLE mon_endpoint_device ADD COLUMN is_default boolean NOT NULL DEFAULT false;
UPDATE mon_endpoint_device SET is_default=true WHERE id IN (
    SELECT DISTINCT ON (device_id) id FROM mon_endpoint_device ORDER BY device_id,managed DESC,id
);
CREATE UNIQUE INDEX mon_default_device ON mon_endpoint_device(device_id) WHERE is_default;
