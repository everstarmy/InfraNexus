CREATE TABLE mon_alert_policy (
 id uuid PRIMARY KEY, revision bigint UNIQUE NOT NULL, actor uuid NOT NULL,
 at timestamptz NOT NULL DEFAULT now(), request_id text NOT NULL, config jsonb NOT NULL
);
ALTER TABLE mon_platform_check ADD COLUMN elapsed_sec bigint NOT NULL DEFAULT 0,
 ADD COLUMN reminder_sec bigint NOT NULL DEFAULT 0, ADD COLUMN reminders int NOT NULL DEFAULT 0,
 ADD COLUMN policy_revision bigint NOT NULL DEFAULT 0;
ALTER TABLE mon_incident_outbox DROP CONSTRAINT mon_incident_outbox_incident_id_event_key;
CREATE UNIQUE INDEX mon_incident_transition ON mon_incident_outbox(incident_id,event) WHERE event <> 'reminder';
CREATE INDEX mon_reminder_latest ON mon_incident_outbox(incident_id,created_at DESC) WHERE event='reminder';

CREATE VIEW mon_alert_target AS
 SELECT n.id node_id,coalesce(p.config->'groups'->e.group_name,p.config->'global') rules,
 EXISTS(SELECT FROM jsonb_array_elements(p.config->'windows') w
 WHERE (w->>'group'='' OR w->>'group'=e.group_name)
 AND now()>=(w->>'start')::timestamptz AND now()<(w->>'end')::timestamptz) maintenance
 FROM mon_executor n LEFT JOIN mon_enrollment e ON e.node_id=n.id AND e.state='approved'
 LEFT JOIN (SELECT config FROM mon_alert_policy ORDER BY revision DESC LIMIT 1) p ON true;
ALTER VIEW mon_incident_suppression RENAME TO mon_incident_holds_active;
CREATE VIEW mon_incident_suppression AS
 SELECT incident_id FROM mon_incident_holds_active
 UNION ALL SELECT i.id FROM mon_incident i JOIN mon_alert_target t ON t.node_id=i.node_id WHERE t.maintenance;
CREATE VIEW mon_alert_delivery AS
 SELECT o.id, (a.level='critical' OR coalesce(t.rules->>'inbox','warning')='warning') inbox,
 (a.level='critical' OR coalesce(t.rules->>'external','warning')='warning') external,
 (o.event='reminder' AND (a.state<>'open' OR a.pending>0 OR coalesce((t.rules->>'repeat_min')::int,0)=0
 OR EXISTS(SELECT FROM mon_incident_outbox x WHERE x.incident_id=a.id AND x.event IN ('reminder','escalated') AND x.created_at>o.created_at))) obsolete
 FROM mon_incident_outbox o JOIN mon_incident a ON a.id=o.incident_id
 LEFT JOIN mon_alert_target t ON t.node_id=a.node_id;
