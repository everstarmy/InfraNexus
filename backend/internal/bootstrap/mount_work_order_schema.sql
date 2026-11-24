CREATE TABLE ast_ticket (
    id uuid PRIMARY KEY,
    version bigint NOT NULL CHECK (version > 0),
    number varchar(64) NOT NULL UNIQUE,
    title varchar(128) NOT NULL,
    notes varchar(2048) NOT NULL,
    state varchar(24) NOT NULL CHECK (state IN ('draft','submitted','approved','executing','acceptance_pending','completed','canceled')),
    applicant_id uuid NOT NULL REFERENCES users(id),
    item_count integer NOT NULL CHECK (item_count BETWEEN 1 AND 100),
    plan jsonb NOT NULL CHECK (jsonb_typeof(plan) = 'array' AND jsonb_array_length(plan) = item_count),
    reservation_expires_at timestamptz,
    started_at timestamptz,
    completed_at timestamptz,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    CHECK ((state = 'completed') = (completed_at IS NOT NULL)),
    CHECK (state NOT IN ('approved','executing','acceptance_pending') OR reservation_expires_at IS NOT NULL),
    CHECK (state NOT IN ('executing','acceptance_pending','completed') OR started_at IS NOT NULL)
);
CREATE INDEX ix_ast_ticket_state_created ON ast_ticket (state, created_at DESC, id DESC);
CREATE INDEX ix_ast_ticket_expiry ON ast_ticket (reservation_expires_at, id) WHERE state = 'approved';

CREATE TABLE ast_ticket_action (
    id uuid PRIMARY KEY,
    order_id uuid NOT NULL REFERENCES ast_ticket(id),
    version bigint NOT NULL,
    action varchar(32) NOT NULL,
    state varchar(24) NOT NULL,
    reason varchar(1024) NOT NULL,
    actor_id uuid REFERENCES users(id),
    request_id varchar(128) NOT NULL,
    recorded_at timestamptz NOT NULL,
    UNIQUE (order_id, version),
    UNIQUE (order_id, id)
);
CREATE TRIGGER immutable_ticket_action BEFORE UPDATE OR DELETE ON ast_ticket_action
    FOR EACH ROW EXECUTE FUNCTION receiving_immutable();

CREATE TABLE ast_ticket_device_claim (
    device_id uuid PRIMARY KEY REFERENCES ast_device(id),
    order_id uuid NOT NULL REFERENCES ast_ticket(id)
);
CREATE INDEX ix_ticket_claim_order ON ast_ticket_device_claim (order_id);
ALTER TABLE dc_rack_unit_allocation ADD COLUMN IF NOT EXISTS order_id uuid;
ALTER TABLE dc_rack_unit_allocation ADD CONSTRAINT fk_rack_unit_order FOREIGN KEY (order_id) REFERENCES ast_ticket(id);
CREATE INDEX ix_rack_unit_order ON dc_rack_unit_allocation (order_id);
CREATE INDEX ix_rack_unit_active_device ON dc_rack_unit_allocation (subject_id) WHERE deleted_at IS NULL AND state = 'in_use';

CREATE TABLE ipam_allocation (
    id uuid PRIMARY KEY,
    address_id uuid NOT NULL UNIQUE REFERENCES ipam_ip_address(id),
    order_id uuid NOT NULL REFERENCES ast_ticket(id),
    device_id uuid NOT NULL REFERENCES ast_device(id),
    role varchar(32) NOT NULL,
    port varchar(64) NOT NULL
);
CREATE INDEX ix_ipam_allocation_order ON ipam_allocation (order_id);
CREATE INDEX ix_ipam_allocation_device ON ipam_allocation (device_id);

CREATE TABLE ast_execution_fact (
    id uuid PRIMARY KEY,
    order_id uuid NOT NULL REFERENCES ast_ticket(id),
    action_id uuid NOT NULL,
    order_version bigint NOT NULL,
    device_id uuid NOT NULL REFERENCES ast_device(id),
    outcome varchar(16) NOT NULL CHECK (outcome IN ('installed','failed','restored')),
    effective_at timestamptz NOT NULL,
    recorded_at timestamptz NOT NULL,
    evidence varchar(1024) NOT NULL CHECK (length(btrim(evidence)) > 0),
    network_verified boolean NOT NULL,
    FOREIGN KEY (order_id, action_id) REFERENCES ast_ticket_action(order_id, id),
    UNIQUE (action_id, device_id)
);
CREATE INDEX ix_execution_fact_latest ON ast_execution_fact (order_id, device_id, order_version DESC);
CREATE INDEX ix_execution_fact_order ON ast_execution_fact (order_id, order_version DESC, id DESC);
CREATE TRIGGER immutable_execution_fact BEFORE UPDATE OR DELETE ON ast_execution_fact
    FOR EACH ROW EXECUTE FUNCTION receiving_immutable();

CREATE TABLE ast_device_position_history (
    id uuid PRIMARY KEY,
    order_id uuid NOT NULL REFERENCES ast_ticket(id),
    action_id uuid NOT NULL,
    device_id uuid NOT NULL REFERENCES ast_device(id),
    rack_id uuid NOT NULL REFERENCES dc_location(uid),
    source_custody_id uuid REFERENCES ast_custody_location(id),
    rack_path text NOT NULL,
    start_unit integer NOT NULL CHECK (start_unit > 0),
    height_u integer NOT NULL CHECK (height_u > 0),
    state varchar(16) NOT NULL CHECK (state IN ('reserved','released','in_use')),
    effective_at timestamptz NOT NULL,
    field_at timestamptz,
    FOREIGN KEY (order_id, action_id) REFERENCES ast_ticket_action(order_id, id),
    UNIQUE (action_id, device_id)
);
CREATE INDEX ix_device_position_history ON ast_device_position_history (device_id, effective_at DESC, id DESC);
CREATE TRIGGER immutable_device_position_history BEFORE UPDATE OR DELETE ON ast_device_position_history
    FOR EACH ROW EXECUTE FUNCTION receiving_immutable();

CREATE TABLE ipam_ip_history (
    id uuid PRIMARY KEY,
    order_id uuid NOT NULL REFERENCES ast_ticket(id),
    action_id uuid NOT NULL,
    allocation_id uuid NOT NULL,
    address_id uuid NOT NULL REFERENCES ipam_ip_address(id),
    device_id uuid NOT NULL REFERENCES ast_device(id),
    subnet_id uuid NOT NULL REFERENCES ipam_subnet(id),
    network_scope uuid NOT NULL REFERENCES ipam_network_scope(id),
    address varchar(15) NOT NULL,
    cidr varchar(32) NOT NULL,
    vlan_id integer,
    usage_type varchar(32) NOT NULL,
    role varchar(32) NOT NULL,
    port varchar(64) NOT NULL,
    from_state varchar(16) NOT NULL,
    to_state varchar(16) NOT NULL,
    effective_at timestamptz NOT NULL,
    field_at timestamptz,
    recorded_at timestamptz NOT NULL,
    FOREIGN KEY (order_id, action_id) REFERENCES ast_ticket_action(order_id, id),
    UNIQUE (action_id, address_id)
);
CREATE INDEX ix_ip_history_device ON ipam_ip_history (device_id, effective_at DESC, id DESC);
CREATE INDEX ix_ip_history_address ON ipam_ip_history (address_id, effective_at DESC, id DESC);
CREATE TRIGGER immutable_ip_history BEFORE UPDATE OR DELETE ON ipam_ip_history
    FOR EACH ROW EXECUTE FUNCTION receiving_immutable();

CREATE TABLE ast_lifecycle_outbox (
    id uuid PRIMARY KEY,
    action_id uuid NOT NULL,
    order_id uuid NOT NULL REFERENCES ast_ticket(id),
    device_id uuid NOT NULL REFERENCES ast_device(id),
    order_version bigint NOT NULL,
    schema_version integer NOT NULL CHECK (schema_version > 0),
    event_type varchar(64) NOT NULL,
    occurred_at timestamptz NOT NULL,
    FOREIGN KEY (order_id, action_id) REFERENCES ast_ticket_action(order_id, id),
    UNIQUE (action_id, device_id)
);

CREATE FUNCTION dc_rack_zone_mount_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    target uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.rack_id ELSE NEW.rack_id END;
BEGIN
    IF TG_OP = 'UPDATE' AND NEW.security_zone_id = OLD.security_zone_id THEN
        RETURN NEW;
    END IF;
    IF EXISTS (
        SELECT 1 FROM dc_rack_unit_allocation u
        JOIN ipam_allocation a ON a.order_id = u.order_id AND a.device_id = u.subject_id
        WHERE u.rack_id = target AND u.deleted_at IS NULL
    ) THEN
        RAISE foreign_key_violation USING MESSAGE = 'rack zone is referenced by allocated addresses';
    END IF;
    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER rack_zone_mount_guard BEFORE INSERT OR UPDATE OR DELETE ON dc_rack_security_zone
    FOR EACH ROW EXECUTE FUNCTION dc_rack_zone_mount_guard();

ALTER TABLE ast_device ALTER COLUMN current_custody_location_id DROP NOT NULL;
