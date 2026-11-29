ALTER TABLE part_item ALTER COLUMN source_receipt_component_id DROP NOT NULL;
ALTER TABLE part_item ADD COLUMN IF NOT EXISTS repair_order_id uuid;
ALTER TABLE part_item ADD CONSTRAINT fk_part_repair_order FOREIGN KEY (repair_order_id) REFERENCES ast_ticket(id);
ALTER TABLE part_item ADD CONSTRAINT ck_part_source CHECK (num_nonnulls(source_receipt_component_id, repair_order_id) = 1);
CREATE FUNCTION warranty_source_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.repair_order_id IS DISTINCT FROM OLD.repair_order_id OR NEW.source_receipt_component_id IS DISTINCT FROM OLD.source_receipt_component_id THEN
  RAISE EXCEPTION 'component source cannot change' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER warranty_source_immutable BEFORE UPDATE OF repair_order_id,source_receipt_component_id ON part_item
FOR EACH ROW EXECUTE FUNCTION warranty_source_immutable();
DROP TRIGGER final_part_source ON part_item;
CREATE CONSTRAINT TRIGGER final_part_source AFTER INSERT ON part_item DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW WHEN (NEW.source_receipt_component_id IS NOT NULL) EXECUTE FUNCTION receiving_final_source();

ALTER TABLE part_current_placement DROP CONSTRAINT ck_part_current_placement_target;
ALTER TABLE part_current_placement ADD CONSTRAINT ck_part_current_placement_target CHECK (
 (kind='installed' AND allocation_id IS NOT NULL AND custody_location_id IS NULL) OR
 (kind IN ('stored','quarantined') AND allocation_id IS NULL AND custody_location_id IS NOT NULL) OR
 (kind='vendor' AND allocation_id IS NULL AND custody_location_id IS NULL)
);
CREATE TABLE ast_warranty_repair (
 id uuid PRIMARY KEY, version bigint NOT NULL DEFAULT 1,
 created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL,
 order_id uuid NOT NULL REFERENCES ast_ticket(id), device_id uuid NOT NULL REFERENCES ast_device(id),
 failed_id uuid UNIQUE NOT NULL REFERENCES part_item(id), installed_id uuid NOT NULL REFERENCES part_item(id),
 supply text NOT NULL CHECK (supply IN ('vendor','stock')), vendor text NOT NULL, fault text NOT NULL,
 disposition text NOT NULL CHECK (disposition IN ('vendor','quarantined')),
 restock_location_id uuid REFERENCES ast_custody_location(id), received_id uuid UNIQUE REFERENCES part_item(id),
 CHECK ((supply='stock')=(restock_location_id IS NOT NULL)), CHECK (received_id IS NULL OR supply='stock')
);
CREATE INDEX ix_warranty_repair_pending ON ast_warranty_repair(created_at DESC,id DESC) WHERE supply='stock' AND received_id IS NULL;
CREATE INDEX ix_warranty_repair_installed ON ast_warranty_repair(installed_id);
CREATE INDEX ix_warranty_repair_device ON ast_warranty_repair(device_id,created_at DESC);
