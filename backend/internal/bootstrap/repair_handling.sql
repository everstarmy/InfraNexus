ALTER TABLE ast_purchase_line ADD COLUMN IF NOT EXISTS warranty_contract_no varchar(128) NOT NULL DEFAULT '', ADD COLUMN IF NOT EXISTS warranty_sla varchar(256) NOT NULL DEFAULT '';
ALTER TABLE ast_device ADD COLUMN IF NOT EXISTS warranty_contract_no varchar(128) NOT NULL DEFAULT '', ADD COLUMN IF NOT EXISTS warranty_sla varchar(256) NOT NULL DEFAULT '';
CREATE FUNCTION freeze_purchase_warranty_contract() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF EXISTS (SELECT 1 FROM ast_purchase_batch WHERE id=OLD.purchase_batch_id AND state <> 'draft') THEN
  RAISE EXCEPTION 'submitted warranty contract is frozen' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER purchase_warranty_contract_guard BEFORE UPDATE ON ast_purchase_line FOR EACH ROW
WHEN ((OLD.warranty_contract_no,OLD.warranty_sla) IS DISTINCT FROM (NEW.warranty_contract_no,NEW.warranty_sla))
EXECUTE FUNCTION freeze_purchase_warranty_contract();
ALTER TABLE ast_warranty_repair ADD COLUMN coverage jsonb, ADD COLUMN returned_part_id uuid REFERENCES part_item(id),
 ADD COLUMN handling_state text NOT NULL DEFAULT 'open' CHECK (handling_state IN ('open','sent','returned','requested','approved','disposed')),
 ADD COLUMN handling_events jsonb;
ALTER TABLE part_current_placement DROP CONSTRAINT ck_part_current_placement_target;
ALTER TABLE part_current_placement ADD CONSTRAINT ck_part_current_placement_target CHECK (
 (kind='installed' AND allocation_id IS NOT NULL AND custody_location_id IS NULL) OR
 (kind IN ('stored','quarantined') AND allocation_id IS NULL AND custody_location_id IS NOT NULL) OR
 (kind IN ('vendor','disposed') AND allocation_id IS NULL AND custody_location_id IS NULL));
CREATE TABLE ast_repair_certificate (
 id uuid PRIMARY KEY REFERENCES ast_warranty_repair(id), version bigint NOT NULL DEFAULT 1,
 created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL, content bytea NOT NULL);
