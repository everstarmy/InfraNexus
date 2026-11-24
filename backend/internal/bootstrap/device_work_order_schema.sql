ALTER TABLE ast_ticket ADD COLUMN kind varchar(24) NOT NULL DEFAULT 'mount'
    CHECK (kind IN ('mount','management_ip','configuration','warranty','offboard'));
ALTER TABLE ast_ticket ADD COLUMN change_options jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(change_options) = 'object');

CREATE TABLE ast_ticket_part_claim (
    part_id uuid PRIMARY KEY REFERENCES part_item(id),
    order_id uuid NOT NULL REFERENCES ast_ticket(id)
);
CREATE INDEX ix_ticket_part_claim_order ON ast_ticket_part_claim(order_id);

ALTER TABLE ast_execution_fact DROP CONSTRAINT ast_execution_fact_outcome_check;
ALTER TABLE ast_execution_fact ADD CONSTRAINT ast_execution_fact_outcome_check
    CHECK (outcome IN ('installed','failed','restored','verified','powered_off','ips_released','dismounted','stored'));

CREATE OR REPLACE FUNCTION dc_rack_zone_mount_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    target uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.rack_id ELSE NEW.rack_id END;
BEGIN
    IF TG_OP = 'UPDATE' AND NEW.security_zone_id = OLD.security_zone_id THEN
        RETURN NEW;
    END IF;
    IF EXISTS (
        SELECT 1 FROM dc_rack_unit_allocation u
        JOIN ipam_allocation a ON a.device_id = u.subject_id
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
