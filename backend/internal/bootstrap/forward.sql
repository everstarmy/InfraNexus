CREATE TABLE mon_forward_route(
 id uuid PRIMARY KEY, revision text NOT NULL, enabled boolean NOT NULL, owner_id uuid NOT NULL,
 critical boolean NOT NULL,device_id uuid, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE mon_forward_job(
 id uuid PRIMARY KEY,route_id uuid NOT NULL REFERENCES mon_forward_route(id),revision text NOT NULL,
 event_id uuid REFERENCES mon_incident_outbox(id), actor uuid NOT NULL,
 state text NOT NULL DEFAULT 'pending', attempts int NOT NULL DEFAULT 0,created_at timestamptz NOT NULL DEFAULT now(),
 next_at timestamptz NOT NULL DEFAULT now(),expires_at timestamptz NOT NULL,attempted_at timestamptz,
 UNIQUE(route_id,event_id)
);
CREATE INDEX mon_forward_recent ON mon_forward_job(route_id,attempted_at);
CREATE INDEX mon_forward_pending ON mon_forward_job(next_at) WHERE state='pending';
CREATE TABLE mon_forward_audit(
 id uuid PRIMARY KEY, route_id uuid NOT NULL,job_id uuid,actor uuid NOT NULL,action text NOT NULL,
 note text NOT NULL,request_id text NOT NULL,created_at timestamptz NOT NULL DEFAULT now()
);
CREATE VIEW mon_forward_operator AS SELECT u.id FROM users u
 JOIN sys_user_roles ur ON ur.user_id=u.id JOIN roles r ON ur.role_id=r.id
 LEFT JOIN sys_role_permissions rp ON rp.role_id=r.id LEFT JOIN permissions p ON p.id=rp.permission_id AND p.deleted_at IS NULL
 WHERE u.status=1 AND u.deleted_at IS NULL AND r.status=1 AND r.deleted_at IS NULL
 GROUP BY u.id HAVING bool_or(r.code='admin') OR bool_or(p.code='api:POST:/api/v1/collection/forward');
CREATE TABLE mon_forward_attempt (
 id uuid PRIMARY KEY, route_id uuid NOT NULL, job_id uuid NOT NULL REFERENCES mon_forward_job(id) ON DELETE CASCADE,
 started_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX mon_forward_rate ON mon_forward_attempt(route_id,started_at);
INSERT INTO mon_forward_route(id,revision,enabled,owner_id,critical)
VALUES('00000000-0000-4000-8000-000000000012','inbox',true,'00000000-0000-0000-0000-000000000000',false);
