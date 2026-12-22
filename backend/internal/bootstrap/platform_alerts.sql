-- A platform incident has an executor identity, never a placeholder asset.
DROP VIEW mon_incident_suppression;
ALTER TABLE mon_incident
 ALTER COLUMN device_id DROP NOT NULL,
 ADD COLUMN node_id uuid REFERENCES mon_executor(id),
 ADD COLUMN auto_muted boolean NOT NULL DEFAULT false,
 ADD COLUMN summary text NOT NULL DEFAULT '',
 ADD CONSTRAINT mon_incident_subject CHECK (num_nonnulls(device_id,node_id)=1);
CREATE UNIQUE INDEX mon_platform_active ON mon_incident(node_id,code) WHERE node_id IS NOT NULL AND ended_at IS NULL;
ALTER TABLE mon_incident_history RENAME COLUMN device_id TO subject_id;
ALTER TABLE mon_incident_hold RENAME COLUMN device_id TO subject_id;
CREATE VIEW mon_incident_suppression AS
 SELECT a.id AS incident_id FROM mon_incident a JOIN mon_incident_hold h ON coalesce(a.device_id,a.node_id)=h.subject_id
 JOIN mon_incident origin ON origin.id=h.origin AND (origin.node_id IS NULL)=(a.node_id IS NULL)
 WHERE (h.resource='' OR h.resource=a.resource) AND (h.code='' OR (h.code=a.code AND h.rule=a.rule))
 AND h.released IS NULL AND now()>=h.starts AND now()<h.until_at
 AND (h.parent IS NULL OR EXISTS (SELECT 1 FROM mon_incident p WHERE p.id=h.parent AND p.ended_at IS NULL))
 UNION ALL SELECT id FROM mon_incident WHERE auto_muted;

CREATE TABLE mon_platform_check (
 id uuid PRIMARY KEY, node_id uuid NOT NULL REFERENCES mon_executor(id),code text NOT NULL,
 evaluated timestamptz NOT NULL, evidence timestamptz, bad_since timestamptz,
 skipped bigint NOT NULL DEFAULT 0, session_start timestamptz,
 UNIQUE(node_id,code)
);
