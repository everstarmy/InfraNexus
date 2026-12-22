CREATE TABLE mon_poll_policy (
 id uuid PRIMARY KEY,
 scope text NOT NULL,
 capability text NOT NULL CHECK (capability IN ('probe','configuration','health','performance','alerts')),
 enabled boolean NOT NULL,
 interval_seconds integer NOT NULL CHECK(interval_seconds BETWEEN 1 AND 604800),
 timeout_seconds integer NOT NULL CHECK(timeout_seconds BETWEEN 1 AND 3600),
 version bigint NOT NULL DEFAULT 1,
 actor_id uuid,
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(scope,capability)
);
INSERT INTO mon_poll_policy(id,scope,capability,enabled,interval_seconds,timeout_seconds)
SELECT gen_random_uuid(),'global',cap,true,period,budget FROM (VALUES
 ('probe',30,10),('configuration',21600,90),('health',300,45),('performance',60,30),('alerts',60,30)
) AS defaults(cap,period,budget);
CREATE TABLE mon_poll_task (
 id uuid PRIMARY KEY,
 device_id uuid NOT NULL REFERENCES ast_device(id),
 endpoint_id uuid NOT NULL REFERENCES mon_endpoint(id),
 version bigint NOT NULL,
 capability text NOT NULL,
 fingerprint text NOT NULL,
 actor_id uuid,
 request_id text NOT NULL DEFAULT '',
 state text NOT NULL CHECK(state IN ('queued','running','succeeded','failed','expired','canceled')),
 reason text NOT NULL DEFAULT '',
 queued_at timestamptz NOT NULL,
 started_at timestamptz,
 deadline timestamptz NOT NULL,
 finished_at timestamptz
);
CREATE UNIQUE INDEX mon_one_manual ON mon_poll_task(endpoint_id,capability) WHERE actor_id IS NOT NULL AND state IN ('queued','running');
CREATE UNIQUE INDEX mon_one_running ON mon_poll_task(endpoint_id) WHERE state='running';
CREATE INDEX mon_poll_outstanding ON mon_poll_task(deadline) WHERE state IN ('queued','running');
CREATE INDEX mon_poll_owner ON mon_poll_task(actor_id,queued_at DESC);
