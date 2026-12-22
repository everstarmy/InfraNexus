CREATE VIEW mon_incident_recipient AS
 SELECT u.id FROM users u JOIN sys_user_roles ur ON ur.user_id=u.id
 JOIN roles r ON r.id=ur.role_id AND r.status=1 AND r.deleted_at IS NULL
 LEFT JOIN sys_role_permissions rp ON rp.role_id=r.id
 LEFT JOIN permissions p ON p.id=rp.permission_id AND p.deleted_at IS NULL
 WHERE u.status=1 AND u.deleted_at IS NULL
 GROUP BY u.id HAVING bool_or(r.code='admin') OR
 (bool_or(p.code='api:GET:/api/v1/collection/incidents') AND bool_or(p.code='collection:incidents:notify'));
CREATE TABLE mon_incident_delivery (
 id uuid PRIMARY KEY,event_id uuid NOT NULL REFERENCES mon_incident_outbox(id),recipient_id uuid NOT NULL,
 channel text NOT NULL DEFAULT 'inbox', state text NOT NULL DEFAULT 'pending',
 next_at timestamptz NOT NULL DEFAULT now(),expires_at timestamptz NOT NULL,finished_at timestamptz,
 UNIQUE(event_id,recipient_id,channel)
);
CREATE INDEX mon_incident_recipient_rate ON mon_incident_delivery(recipient_id,finished_at) WHERE state='delivered';
CREATE INDEX mon_incident_due ON mon_incident_delivery(next_at,id) WHERE state='pending';
