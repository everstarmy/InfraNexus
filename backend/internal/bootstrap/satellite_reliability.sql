ALTER TABLE mon_enrollment ADD COLUMN lease_hours integer NOT NULL DEFAULT 0 CHECK(lease_hours BETWEEN 0 AND 720);
ALTER TABLE mon_executor ADD COLUMN lease_until timestamptz, ADD COLUMN free_bytes bigint NOT NULL DEFAULT 0;
CREATE TABLE mon_collection_gap (
 id uuid PRIMARY KEY,
 node_id uuid NOT NULL REFERENCES mon_executor(id),
 generation bigint NOT NULL,
 task_id uuid NOT NULL,
 capability text NOT NULL,
 reason text NOT NULL,
 observed_at timestamptz NOT NULL,
 received_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX mon_gap_recent ON mon_collection_gap(node_id, generation, observed_at DESC);

-- A disconnected owner cannot release its slot on a rebind. Retire it in
-- the same transaction that fences the old version, including key rotation.
CREATE FUNCTION mon_fence_satellite_tasks() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 UPDATE mon_poll_task SET state='canceled', reason='stale', finished_at=clock_timestamp()
 WHERE endpoint_id=NEW.id AND satellite_id IS NOT NULL AND version<>NEW.version
 AND state IN ('queued','running');
 RETURN NEW;
END;
$$;
CREATE TRIGGER mon_fence_after_rebind AFTER UPDATE OF version ON mon_endpoint
 FOR EACH ROW WHEN (OLD.version IS DISTINCT FROM NEW.version) EXECUTE FUNCTION mon_fence_satellite_tasks();
