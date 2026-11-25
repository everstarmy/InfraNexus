DELETE FROM dc_rack_unit_allocation WHERE order_id IS NOT NULL;

DROP FUNCTION IF EXISTS dc_rack_zone_mount_guard() CASCADE;

DROP TABLE IF EXISTS
    ast_lifecycle_outbox,
    ipam_ip_history,
    ast_device_position_history,
    ast_execution_fact,
    ast_ticket_part_claim,
    ast_ticket_task_device_claim,
    ipam_allocation,
    ast_ticket_device_claim,
    ast_ticket_action,
    ast_ticket_approval_step,
    ast_ticket_task,
    ast_ticket,
    ast_workflow_template CASCADE;

CREATE TABLE ast_workflow_template (
    id uuid PRIMARY KEY,
    code varchar(64) NOT NULL UNIQUE,
    name varchar(128) NOT NULL,
    description varchar(1024) NOT NULL DEFAULT '',
    task_types jsonb NOT NULL DEFAULT '[]'::jsonb,
    approval_mode varchar(16) NOT NULL DEFAULT 'single' CHECK (approval_mode IN ('none', 'single', 'any', 'all')),
    approval_steps jsonb NOT NULL DEFAULT '[]'::jsonb,
    auto_execute boolean NOT NULL DEFAULT false,
    auto_accept boolean NOT NULL DEFAULT false,
    is_builtin boolean NOT NULL DEFAULT false,
    is_enabled boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO ast_workflow_template (
    id, code, name, description, task_types, approval_mode, approval_steps, auto_execute, auto_accept, is_builtin, is_enabled
) VALUES (
    '00000000-0000-4000-8000-000000000101',
    'default-standard',
    '标准单级审批流程',
    '内置通用工单流程，支持多任务分波次编排，提交后经过审批与预占、现场执行、验收归档',
    '["device.mount","device.relocate","device.management_ip","device.configuration","device.warranty","device.offboard","generic.manual"]'::jsonb,
    'single',
    '[{"step_order":1,"step_name":"工单资源审批","mode":"single","approver_roles":[]}]'::jsonb,
    false,
    false,
    true,
    true
) ON CONFLICT (code) DO NOTHING;

CREATE TABLE ast_ticket (
    id uuid PRIMARY KEY,
    number varchar(64) NOT NULL UNIQUE,
    order_kind varchar(64) NOT NULL DEFAULT 'multi_task',
    title varchar(256) NOT NULL,
    notes varchar(1024) NOT NULL DEFAULT '',
    workflow_template_id uuid NOT NULL REFERENCES ast_workflow_template(id) ON DELETE RESTRICT,
    workflow_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
    state varchar(24) NOT NULL CHECK (state IN (
        'draft', 'submitted', 'approved', 'executing',
        'acceptance_pending', 'completed', 'rejected', 'canceled'
    )),
    reservation_expires_at timestamptz,
    created_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    submitted_by uuid REFERENCES users(id) ON DELETE RESTRICT,
    submitted_at timestamptz,
    approved_by uuid REFERENCES users(id) ON DELETE RESTRICT,
    approved_at timestamptz,
    started_by uuid REFERENCES users(id) ON DELETE RESTRICT,
    started_at timestamptz,
    acceptance_submitted_by uuid REFERENCES users(id) ON DELETE RESTRICT,
    acceptance_submitted_at timestamptz,
    completed_by uuid REFERENCES users(id) ON DELETE RESTRICT,
    completed_at timestamptz,
    rejected_by uuid REFERENCES users(id) ON DELETE RESTRICT,
    rejected_at timestamptz,
    rejected_reason varchar(1024) NOT NULL DEFAULT '',
    returned_reason varchar(1024) NOT NULL DEFAULT '',
    canceled_by uuid REFERENCES users(id) ON DELETE RESTRICT,
    canceled_at timestamptz,
    cancel_reason varchar(1024) NOT NULL DEFAULT '',
    version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX ix_ast_ticket_state_updated ON ast_ticket (state, updated_at DESC, id DESC);
CREATE INDEX ix_ast_ticket_expiry ON ast_ticket (reservation_expires_at)
    WHERE state = 'approved' AND reservation_expires_at IS NOT NULL;

CREATE TABLE ast_ticket_task (
    id uuid PRIMARY KEY,
    order_id uuid NOT NULL REFERENCES ast_ticket(id) ON DELETE CASCADE,
    task_type varchar(64) NOT NULL,
    stage_order integer NOT NULL CHECK (stage_order >= 1),
    sequence integer NOT NULL CHECK (sequence >= 1),
    title varchar(256) NOT NULL DEFAULT '',
    payload jsonb NOT NULL DEFAULT '{}'::jsonb,
    state varchar(24) NOT NULL DEFAULT 'pending' CHECK (state IN (
        'pending', 'ready', 'executing', 'completed', 'canceled'
    )),
    started_at timestamptz,
    completed_at timestamptz,
    canceled_at timestamptz,
    canceled_by uuid REFERENCES users(id) ON DELETE RESTRICT,
    cancel_reason varchar(1024) NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX ix_ast_ticket_task_order ON ast_ticket_task (order_id, stage_order, sequence, id);
CREATE INDEX ix_ast_ticket_task_type ON ast_ticket_task (task_type);

CREATE TABLE ast_ticket_approval_step (
    id uuid PRIMARY KEY,
    order_id uuid NOT NULL REFERENCES ast_ticket(id) ON DELETE CASCADE,
    step_order integer NOT NULL CHECK (step_order >= 1),
    step_name varchar(128) NOT NULL,
    mode varchar(16) NOT NULL DEFAULT 'single' CHECK (mode IN ('single', 'any', 'all')),
    approver_roles jsonb NOT NULL DEFAULT '[]'::jsonb,
    state varchar(24) NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'approved', 'rejected', 'skipped')),
    acted_by uuid REFERENCES users(id) ON DELETE RESTRICT,
    acted_at timestamptz,
    comment varchar(1024) NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (order_id, step_order)
);

CREATE TABLE ast_ticket_action (
    id uuid PRIMARY KEY,
    order_id uuid NOT NULL REFERENCES ast_ticket(id) ON DELETE CASCADE,
    task_id uuid REFERENCES ast_ticket_task(id) ON DELETE RESTRICT,
    action_type varchar(48) NOT NULL,
    actor_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    from_state varchar(32) NOT NULL DEFAULT '',
    to_state varchar(32) NOT NULL DEFAULT '',
    comment varchar(1024) NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX ix_ast_ticket_action_order ON ast_ticket_action (order_id, created_at DESC, id DESC);

CREATE TABLE ast_ticket_device_claim (
    id uuid PRIMARY KEY,
    order_id uuid NOT NULL REFERENCES ast_ticket(id) ON DELETE RESTRICT,
    device_id uuid NOT NULL REFERENCES ast_device(id) ON DELETE RESTRICT,
    claim_kind varchar(32) NOT NULL DEFAULT 'work_order',
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (device_id)
);

CREATE INDEX ix_ast_ticket_device_claim_order ON ast_ticket_device_claim (order_id);

CREATE TABLE ast_ticket_task_device_claim (
    id uuid PRIMARY KEY,
    order_id uuid NOT NULL REFERENCES ast_ticket(id) ON DELETE CASCADE,
    task_id uuid NOT NULL REFERENCES ast_ticket_task(id) ON DELETE CASCADE,
    device_id uuid NOT NULL REFERENCES ast_device(id) ON DELETE RESTRICT,
    claim_kind varchar(32) NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (task_id, device_id)
);

CREATE INDEX ix_ast_ticket_task_device_claim_order ON ast_ticket_task_device_claim (order_id, device_id);

CREATE TABLE ast_ticket_part_claim (
    id uuid PRIMARY KEY,
    order_id uuid NOT NULL REFERENCES ast_ticket(id) ON DELETE RESTRICT,
    task_id uuid NOT NULL REFERENCES ast_ticket_task(id) ON DELETE RESTRICT,
    device_id uuid NOT NULL REFERENCES ast_device(id) ON DELETE RESTRICT,
    part_id uuid NOT NULL REFERENCES part_item(id) ON DELETE RESTRICT,
    operation varchar(16) NOT NULL DEFAULT 'install' CHECK (operation IN ('install', 'remove')),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (part_id)
);

CREATE INDEX ix_ast_ticket_part_claim_order ON ast_ticket_part_claim (order_id, task_id);

ALTER TABLE dc_rack_unit_allocation
    DROP COLUMN IF EXISTS task_id,
    DROP COLUMN IF EXISTS order_id;

ALTER TABLE dc_rack_unit_allocation
    ADD COLUMN order_id uuid REFERENCES ast_ticket(id) ON DELETE RESTRICT,
    ADD COLUMN task_id uuid REFERENCES ast_ticket_task(id) ON DELETE RESTRICT;

CREATE INDEX ix_dc_rack_unit_allocation_order ON dc_rack_unit_allocation (order_id, task_id)
    WHERE deleted_at IS NULL;

CREATE TABLE ipam_allocation (
    id uuid PRIMARY KEY,
    order_id uuid NOT NULL REFERENCES ast_ticket(id) ON DELETE RESTRICT,
    task_id uuid NOT NULL REFERENCES ast_ticket_task(id) ON DELETE RESTRICT,
    address_id uuid NOT NULL REFERENCES ipam_ip_address(id) ON DELETE RESTRICT,
    device_id uuid NOT NULL REFERENCES ast_device(id) ON DELETE RESTRICT,
    role varchar(32) NOT NULL,
    port varchar(64) NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (address_id)
);

CREATE INDEX ix_ipam_allocation_device ON ipam_allocation (device_id);
CREATE INDEX ix_ipam_allocation_order ON ipam_allocation (order_id, task_id);

CREATE TABLE ast_execution_fact (
    id uuid PRIMARY KEY,
    order_id uuid NOT NULL REFERENCES ast_ticket(id) ON DELETE CASCADE,
    task_id uuid NOT NULL REFERENCES ast_ticket_task(id) ON DELETE CASCADE,
    device_id uuid REFERENCES ast_device(id) ON DELETE RESTRICT,
    subject_key varchar(128) NOT NULL,
    outcome varchar(32) NOT NULL,
    evidence varchar(1024) NOT NULL DEFAULT '',
    network_verified boolean NOT NULL DEFAULT false,
    effective_at timestamptz NOT NULL,
    recorded_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    recorded_at timestamptz NOT NULL DEFAULT now(),
    payload jsonb NOT NULL DEFAULT '{}'::jsonb,
    is_latest boolean NOT NULL DEFAULT true
);

CREATE UNIQUE INDEX uidx_ast_execution_fact_latest ON ast_execution_fact (task_id, subject_key) WHERE is_latest IS TRUE;
CREATE INDEX ix_ast_execution_fact_order ON ast_execution_fact (order_id, recorded_at DESC);

CREATE TABLE ast_device_position_history (
    id uuid PRIMARY KEY,
    order_id uuid NOT NULL REFERENCES ast_ticket(id) ON DELETE RESTRICT,
    task_id uuid NOT NULL REFERENCES ast_ticket_task(id) ON DELETE RESTRICT,
    action_id uuid NOT NULL REFERENCES ast_ticket_action(id) ON DELETE RESTRICT,
    device_id uuid NOT NULL REFERENCES ast_device(id) ON DELETE RESTRICT,
    rack_id uuid NOT NULL REFERENCES dc_location(uid) ON DELETE RESTRICT,
    rack_path varchar(512) NOT NULL DEFAULT '',
    start_unit integer NOT NULL CHECK (start_unit > 0),
    height_u integer NOT NULL CHECK (height_u > 0),
    state varchar(16) NOT NULL CHECK (state IN ('reserved', 'in_use', 'released')),
    field_at timestamptz,
    effective_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (action_id, task_id, device_id, state)
);

CREATE INDEX ix_ast_device_position_history_device ON ast_device_position_history (device_id, effective_at DESC, id DESC);

CREATE TABLE ipam_ip_history (
    id uuid PRIMARY KEY,
    order_id uuid NOT NULL REFERENCES ast_ticket(id) ON DELETE RESTRICT,
    task_id uuid NOT NULL REFERENCES ast_ticket_task(id) ON DELETE RESTRICT,
    action_id uuid NOT NULL REFERENCES ast_ticket_action(id) ON DELETE RESTRICT,
    address_id uuid NOT NULL REFERENCES ipam_ip_address(id) ON DELETE RESTRICT,
    subnet_id uuid NOT NULL REFERENCES ipam_subnet(id) ON DELETE RESTRICT,
    device_id uuid NOT NULL REFERENCES ast_device(id) ON DELETE RESTRICT,
    address varchar(64) NOT NULL DEFAULT '',
    cidr varchar(64) NOT NULL DEFAULT '',
    role varchar(32) NOT NULL DEFAULT '',
    port varchar(64) NOT NULL DEFAULT '',
    from_state varchar(16) NOT NULL,
    to_state varchar(16) NOT NULL,
    field_at timestamptz,
    effective_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (action_id, task_id, address_id, to_state)
);

CREATE INDEX ix_ipam_ip_history_address ON ipam_ip_history (address_id, effective_at DESC, id DESC);
CREATE INDEX ix_ipam_ip_history_device ON ipam_ip_history (device_id, effective_at DESC, id DESC);

CREATE TABLE ast_lifecycle_outbox (
    id uuid PRIMARY KEY,
    order_id uuid NOT NULL REFERENCES ast_ticket(id) ON DELETE RESTRICT,
    task_id uuid REFERENCES ast_ticket_task(id) ON DELETE RESTRICT,
    action_id uuid NOT NULL REFERENCES ast_ticket_action(id) ON DELETE RESTRICT,
    device_id uuid REFERENCES ast_device(id) ON DELETE RESTRICT,
    subject_key varchar(128) NOT NULL,
    event_type varchar(64) NOT NULL,
    payload jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    published_at timestamptz
);

CREATE INDEX ix_ast_lifecycle_outbox_order ON ast_lifecycle_outbox (order_id, created_at);

CREATE FUNCTION dc_rack_zone_mount_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    target_rack uuid := COALESCE(NEW.rack_id, OLD.rack_id);
BEGIN
    IF EXISTS (
        SELECT 1 FROM dc_rack_unit_allocation u
        WHERE u.rack_id = target_rack AND u.state IN ('reserved', 'in_use') AND u.deleted_at IS NULL
    ) THEN
        RAISE unique_violation USING MESSAGE = 'rack has active or reserved unit allocations';
    END IF;
    RETURN COALESCE(NEW, OLD);
END;
$$;

CREATE TRIGGER rack_zone_mount_guard BEFORE UPDATE OR DELETE ON dc_rack_security_zone
    FOR EACH ROW EXECUTE FUNCTION dc_rack_zone_mount_guard();
