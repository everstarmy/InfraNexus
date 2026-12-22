-- Keep active coordination and all evidence references on their original PK.
DROP INDEX mon_poll_owner;
CREATE INDEX mon_poll_owner ON mon_poll_task(actor_id,queued_at DESC) WHERE actor_id IS NOT NULL;
ALTER TABLE mon_poll_task ADD COLUMN archive_retry timestamptz;
CREATE INDEX mon_archive_due ON mon_poll_task(coalesce(archive_retry,finished_at),id)
 WHERE actor_id IS NULL AND finished_at IS NOT NULL AND state IN ('succeeded','failed','expired','canceled');
CREATE INDEX mon_sample_task ON mon_sample(task_id);
CREATE INDEX mon_fos_event_task ON mon_fos_event(task_id);
CREATE INDEX mon_health_evidence ON mon_incident_history(evidence)
 WHERE source='health' AND incident_id IS NOT NULL;
ALTER TABLE mon_poll_task SET (autovacuum_vacuum_scale_factor=0.02, autovacuum_analyze_scale_factor=0.01);

-- The archive needs only one local index per UTC day. A leading zero byte
-- identifies literal text; a leading one marks a packed 32-byte hex value.
CREATE FUNCTION mon_pack_value(v text) RETURNS bytea LANGUAGE sql IMMUTABLE STRICT AS $$
 SELECT CASE WHEN v ~ '^[0-9a-f]{64}$' THEN decode('01'||v,'hex')
 ELSE decode('00','hex')||convert_to(v,'UTF8') END
$$;
CREATE FUNCTION mon_unpack_value(v bytea) RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $$
 SELECT CASE WHEN get_byte(v,0)=1 THEN encode(substr(v,2),'hex')
 ELSE convert_from(substr(v,2),'UTF8') END
$$;
CREATE TABLE mon_task_archive(
 id uuid NOT NULL,finished_at timestamptz NOT NULL,device_id uuid NOT NULL,endpoint_id uuid NOT NULL,
 version bigint NOT NULL,queued_at timestamptz NOT NULL,started_at timestamptz,deadline timestamptz NOT NULL,
 duration_ms bigint,satellite_id uuid,satellite_generation bigint,address_id uuid,
 capability text NOT NULL,state text NOT NULL,reason text NOT NULL,request_id text NOT NULL,
 fingerprint bytea NOT NULL,result_digest bytea,PRIMARY KEY(id,finished_at)
) PARTITION BY RANGE(finished_at);
CREATE VIEW mon_task_log AS
 SELECT id,finished_at,device_id,endpoint_id,version,queued_at,started_at,deadline,duration_ms,satellite_id,satellite_generation,address_id,
 capability,state,reason,request_id,fingerprint,result_digest,actor_id FROM mon_poll_task
 UNION ALL
 SELECT id,finished_at,device_id,endpoint_id,version,queued_at,started_at,deadline,duration_ms,satellite_id,satellite_generation,address_id,
 capability,state,reason,request_id,mon_unpack_value(fingerprint),mon_unpack_value(result_digest),NULL::uuid FROM mon_task_archive;

CREATE TABLE mon_archive_day(
 id uuid PRIMARY KEY,day date NOT NULL, moved bigint NOT NULL, failures bigint NOT NULL,
 last_move timestamptz NOT NULL, removed_at timestamptz
);
CREATE UNIQUE INDEX mon_archive_open ON mon_archive_day(day) WHERE removed_at IS NULL;
CREATE TABLE mon_capacity_sample(
 id uuid PRIMARY KEY, at timestamptz UNIQUE NOT NULL, database_bytes bigint NOT NULL,
 hot_bytes bigint NOT NULL, archive_bytes bigint NOT NULL, index_bytes bigint NOT NULL
);

-- The hot PK already prevents duplicates between concurrent starts. Check
-- past satellite task IDs after insertion so a concurrent move is visible.
CREATE FUNCTION mon_check_archive_id() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF EXISTS(SELECT FROM mon_task_archive WHERE id=NEW.id) THEN
  RAISE unique_violation USING MESSAGE='archived task id';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER mon_archive_guard AFTER INSERT ON mon_poll_task
 FOR EACH ROW WHEN (NEW.satellite_id IS NOT NULL) EXECUTE FUNCTION mon_check_archive_id();
