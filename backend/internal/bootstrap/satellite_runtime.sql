ALTER TABLE mon_executor ADD COLUMN heartbeat_sequence bigint NOT NULL DEFAULT 0,
 ADD COLUMN boot_id uuid, ADD COLUMN node_version text NOT NULL DEFAULT '',
 ADD COLUMN queue_depth bigint NOT NULL DEFAULT 0, ADD COLUMN clock_offset_ms bigint;
ALTER TABLE mon_enrollment ADD COLUMN renewed_at timestamptz;
ALTER TABLE mon_poll_task ADD COLUMN satellite_id uuid REFERENCES mon_executor(id),
 ADD COLUMN satellite_generation bigint, ADD COLUMN result_digest text;
CREATE INDEX mon_remote_queue ON mon_poll_task(satellite_id,satellite_generation,queued_at)
 WHERE state='queued';
