CREATE TABLE mon_incident (
 id uuid PRIMARY KEY,device_id uuid NOT NULL REFERENCES ast_device(id), resource text NOT NULL, code text NOT NULL, rule text NOT NULL,
 state text NOT NULL CHECK(state IN ('open','acknowledged','recovered','closed')),level text NOT NULL,
 first_at timestamptz NOT NULL,last_at timestamptz NOT NULL,ended_at timestamptz,
 occurrences bigint NOT NULL,pending int NOT NULL, required int NOT NULL,expires_at timestamptz,repair_id uuid REFERENCES ast_warranty_repair(id)
);
CREATE UNIQUE INDEX mon_incident_active ON mon_incident(device_id,resource,code,rule) WHERE ended_at IS NULL;
CREATE INDEX mon_incident_latest ON mon_incident(last_at DESC,id DESC);
CREATE INDEX mon_incident_expiry ON mon_incident(expires_at) WHERE ended_at IS NULL;
CREATE INDEX mon_incident_flap ON mon_incident(device_id,resource,code,rule,first_at);
CREATE TABLE mon_incident_cursor (
 id uuid PRIMARY KEY,device_id uuid NOT NULL REFERENCES ast_device(id),resource text NOT NULL,code text NOT NULL,rule text NOT NULL,
 uptime bigint NOT NULL DEFAULT 0,watermark timestamptz NOT NULL, instance uuid, UNIQUE(device_id,resource,code,rule)
);
CREATE TABLE mon_incident_history (
 id uuid NOT NULL,incident_id uuid,device_id uuid NOT NULL, recorded timestamptz NOT NULL DEFAULT clock_timestamp(),
 at timestamptz NOT NULL,source text NOT NULL,evidence uuid NOT NULL,action text NOT NULL,note text NOT NULL,
 actor uuid, request_id text NOT NULL, level text NOT NULL,resource text NOT NULL,code text NOT NULL,rule text NOT NULL,
 PRIMARY KEY(recorded,id)
) PARTITION BY RANGE(recorded);
DO $$ DECLARE d date; BEGIN
 FOR i IN 0..12 LOOP
 d := date_trunc('month',now())+i*interval '1 month';
 EXECUTE format('CREATE TABLE mon_incident_history_%s PARTITION OF mon_incident_history FOR VALUES FROM (%L) TO (%L)',to_char(d,'YYYYMM'),d,d+interval '1 month');
 END LOOP;
END $$;
CREATE TABLE mon_incident_history_default PARTITION OF mon_incident_history DEFAULT;
CREATE INDEX mon_incident_trace ON mon_incident_history(incident_id,recorded DESC);
CREATE TABLE mon_incident_hold (
 id uuid PRIMARY KEY,device_id uuid NOT NULL,rule text NOT NULL,code text NOT NULL,reason text NOT NULL,note text NOT NULL,
 starts timestamptz NOT NULL,until_at timestamptz NOT NULL,parent uuid REFERENCES mon_incident(id),released timestamptz,origin uuid NOT NULL REFERENCES mon_incident(id),resource text NOT NULL DEFAULT ''
);
CREATE INDEX mon_incident_holds ON mon_incident_hold(device_id,until_at) WHERE released IS NULL;
CREATE VIEW mon_incident_suppression AS
 SELECT a.id AS incident_id,h.* FROM mon_incident a JOIN mon_incident_hold h ON a.device_id=h.device_id
 AND (h.resource='' OR h.resource=a.resource) AND (h.code='' OR (h.code=a.code AND h.rule=a.rule))
 WHERE h.released IS NULL AND now()>=h.starts AND now()<h.until_at
 AND (h.parent IS NULL OR EXISTS (SELECT 1 FROM mon_incident p WHERE p.id=h.parent AND p.ended_at IS NULL));
CREATE TABLE mon_incident_outbox (
 id uuid PRIMARY KEY,incident_id uuid NOT NULL REFERENCES mon_incident(id),event text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),
 state text NOT NULL DEFAULT 'pending', UNIQUE(incident_id,event)
);
CREATE INDEX mon_incident_dispatch ON mon_incident_outbox(created_at) WHERE state='pending';
