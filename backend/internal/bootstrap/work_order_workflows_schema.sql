ALTER TABLE ast_workflow_template
    ADD COLUMN IF NOT EXISTS default_tasks jsonb NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1 CHECK (version > 0);

ALTER TABLE ast_ticket
    ADD COLUMN IF NOT EXISTS reserved_at timestamptz;

UPDATE ast_ticket
    SET reserved_at = COALESCE(approved_at, updated_at)
    WHERE state IN ('approved', 'executing', 'acceptance_pending')
      AND reserved_at IS NULL;

DROP INDEX IF EXISTS ix_ast_ticket_expiry;
CREATE INDEX ix_ast_ticket_expiry ON ast_ticket (reservation_expires_at)
    WHERE state IN ('submitted', 'approved') AND reservation_expires_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS ast_ticket_approval_decision (
    id uuid PRIMARY KEY,
    order_id uuid NOT NULL REFERENCES ast_ticket(id) ON DELETE CASCADE,
    step_id uuid NOT NULL REFERENCES ast_ticket_approval_step(id) ON DELETE CASCADE,
    step_order integer NOT NULL CHECK (step_order >= 1),
    actor_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    role_code varchar(64) NOT NULL DEFAULT '',
    decision varchar(16) NOT NULL CHECK (decision IN ('approved', 'rejected')),
    comment varchar(1024) NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (step_id, actor_id)
);

CREATE INDEX IF NOT EXISTS ix_ast_ticket_approval_decision_order
    ON ast_ticket_approval_decision (order_id, step_order, created_at);
