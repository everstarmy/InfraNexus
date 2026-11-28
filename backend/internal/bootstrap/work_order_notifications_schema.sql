ALTER TABLE ast_ticket_task
  ADD COLUMN IF NOT EXISTS execution_mode varchar(16) NOT NULL DEFAULT 'manual',
  ADD COLUMN IF NOT EXISTS auto_exec_status varchar(16) NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS auto_exec_error varchar(1024) NOT NULL DEFAULT '';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_ast_ticket_task_exec_mode') THEN
    ALTER TABLE ast_ticket_task
      ADD CONSTRAINT chk_ast_ticket_task_exec_mode CHECK (execution_mode IN ('manual', 'auto'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_ast_ticket_task_auto_exec_status') THEN
    ALTER TABLE ast_ticket_task
      ADD CONSTRAINT chk_ast_ticket_task_auto_exec_status CHECK (auto_exec_status IN ('', 'succeeded', 'failed'));
  END IF;
END$$;

UPDATE ast_workflow_template SET auto_execute = true WHERE is_builtin = true;

CREATE TABLE IF NOT EXISTS sys_notification (
  id uuid PRIMARY KEY,
  recipient_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category varchar(32) NOT NULL DEFAULT 'work_order',
  event_type varchar(64) NOT NULL,
  title varchar(256) NOT NULL,
  body varchar(1024) NOT NULL DEFAULT '',
  resource_type varchar(32) NOT NULL DEFAULT '',
  resource_id uuid NULL,
  action_url varchar(256) NOT NULL DEFAULT '',
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  action_required boolean NOT NULL DEFAULT false,
  action_state varchar(24) NOT NULL DEFAULT '',
  read_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_sys_notification_recipient_created
  ON sys_notification(recipient_id, created_at DESC);

CREATE INDEX IF NOT EXISTS ix_sys_notification_resource
  ON sys_notification(resource_type, resource_id);
