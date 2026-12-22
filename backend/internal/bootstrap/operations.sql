CREATE TABLE mon_release(
 id uuid PRIMARY KEY, version text NOT NULL, platform text NOT NULL, digest text NOT NULL UNIQUE,
 signature bytea NOT NULL, artifact bytea NOT NULL, actor uuid NOT NULL, request_id text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(version,platform)
);
CREATE TABLE mon_operation(
 id uuid PRIMARY KEY, batch uuid NOT NULL,node_id uuid NOT NULL REFERENCES mon_executor(id),generation bigint NOT NULL,
 action text NOT NULL, release_id uuid REFERENCES mon_release(id), state text NOT NULL,
 actor uuid NOT NULL, request_id text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),expires_at timestamptz NOT NULL,
 finished_at timestamptz, report jsonb, UNIQUE(batch,node_id)
);
CREATE INDEX mon_operation_batch ON mon_operation(batch,state);
CREATE UNIQUE INDEX mon_operation_active ON mon_operation(node_id,generation) WHERE state IN ('queued','held','issued');
CREATE TABLE mon_operation_control(id uuid PRIMARY KEY,batch uuid NOT NULL,actor uuid NOT NULL,request_id text NOT NULL,action text NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
