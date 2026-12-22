UPDATE ast_workflow_template SET task_types=task_types || '["cabling.change"]'::jsonb
 WHERE code='default-standard' AND NOT (task_types @> '["cabling.change"]'::jsonb);
CREATE TABLE cab_work_claim(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 task_id uuid NOT NULL REFERENCES ast_ticket_task(id),
 group_size integer NOT NULL CHECK(group_size BETWEEN 0 AND 2),
 resource_id uuid NOT NULL, lane integer NOT NULL CHECK(lane BETWEEN 0 AND 24),
 active boolean NOT NULL DEFAULT false,
 release_task_id uuid REFERENCES ast_ticket_task(id),
 UNIQUE(resource_id,lane)
);
CREATE INDEX ix_cab_work_task ON cab_work_claim(task_id);
CREATE TABLE cab_work_snapshot(
 task_id uuid PRIMARY KEY REFERENCES ast_ticket_task(id),
 paths jsonb NOT NULL, accepted_at timestamptz NOT NULL
);
ALTER TABLE cab_connection
 ADD COLUMN connect_task_id uuid REFERENCES ast_ticket_task(id),
 ADD COLUMN disconnect_task_id uuid REFERENCES ast_ticket_task(id);
