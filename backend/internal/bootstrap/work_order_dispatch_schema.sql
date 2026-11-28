ALTER TABLE ast_workflow_template
  ADD COLUMN IF NOT EXISTS acceptor_roles jsonb NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE ast_ticket_task
  ADD COLUMN IF NOT EXISTS executor_roles jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS assignee_id uuid NULL REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS assigned_by uuid NULL REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS assigned_at timestamptz NULL;

CREATE INDEX IF NOT EXISTS ix_ast_ticket_task_assignee
  ON ast_ticket_task(assignee_id)
  WHERE assignee_id IS NOT NULL;
