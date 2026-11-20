CREATE TABLE ast_order_contract (
 id uuid PRIMARY KEY, version bigint NOT NULL DEFAULT 1,
 purchase_batch_id uuid NOT NULL REFERENCES ast_purchase_batch(id),
 revision integer NOT NULL CHECK (revision>0), kind text NOT NULL CHECK (kind IN ('original','supplement')),
 filename varchar(255) NOT NULL, uploaded_by uuid NOT NULL,
 content bytea NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 10485760),
 created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL,
 UNIQUE(purchase_batch_id, revision), UNIQUE(purchase_batch_id,id)
);
ALTER TABLE ast_purchase_batch ADD COLUMN IF NOT EXISTS contract_no varchar(128),
 ADD COLUMN IF NOT EXISTS submitted_contract_id uuid, ADD COLUMN IF NOT EXISTS submitted_by uuid;
ALTER TABLE ast_purchase_batch ADD FOREIGN KEY(id, submitted_contract_id) REFERENCES ast_order_contract(purchase_batch_id,id);
CREATE UNIQUE INDEX ux_purchase_supplier_contract ON ast_purchase_batch(supplier_id,contract_no) WHERE contract_no IS NOT NULL;
ALTER TABLE ast_purchase_line ADD COLUMN IF NOT EXISTS unit_price_cents bigint,
 ADD COLUMN IF NOT EXISTS warranty_months integer NOT NULL DEFAULT 0,
 ADD COLUMN IF NOT EXISTS warranty_start_date date, ADD COLUMN IF NOT EXISTS warranty_end_date date,
 ADD COLUMN IF NOT EXISTS warranty_provider varchar(128) NOT NULL DEFAULT '';
ALTER TABLE ast_purchase_line ADD CHECK(unit_price_cents BETWEEN 0 AND 900000000);
ALTER TABLE ast_device ADD COLUMN IF NOT EXISTS acquisition_cents bigint,
 ADD COLUMN IF NOT EXISTS warranty_months integer NOT NULL DEFAULT 0,
 ADD COLUMN IF NOT EXISTS warranty_start_date date, ADD COLUMN IF NOT EXISTS warranty_end_date date,
 ADD COLUMN IF NOT EXISTS warranty_provider varchar(128) NOT NULL DEFAULT '';
CREATE TRIGGER immutable_order_contract BEFORE UPDATE OR DELETE ON ast_order_contract FOR EACH ROW EXECUTE FUNCTION receiving_immutable();
CREATE FUNCTION procurement_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_TABLE_NAME='ast_purchase_batch' THEN
  IF OLD.state <> 'draft' AND (NEW.state='draft' OR (NEW.submitted_by,NEW.submitted_contract_id,NEW.contract_no) IS DISTINCT FROM (OLD.submitted_by,OLD.submitted_contract_id,OLD.contract_no)) THEN
    RAISE EXCEPTION 'submitted order is frozen' USING ERRCODE='23514'; END IF;
  IF OLD.state='draft' AND NEW.state='open' AND (NEW.submitted_by IS NULL OR NEW.submitted_contract_id IS NULL
    OR NOT EXISTS(SELECT 1 FROM ast_purchase_line WHERE purchase_batch_id=NEW.id)
    OR EXISTS(SELECT 1 FROM ast_purchase_line WHERE purchase_batch_id=NEW.id AND unit_price_cents IS NULL)) THEN
    RAISE EXCEPTION 'incomplete order submission' USING ERRCODE='23514'; END IF;
 ELSIF TG_TABLE_NAME='ast_purchase_line' THEN
  IF (NEW.unit_price_cents,NEW.warranty_months,NEW.warranty_start_date,NEW.warranty_end_date,NEW.warranty_provider,NEW.purchase_batch_id)
    IS DISTINCT FROM (OLD.unit_price_cents,OLD.warranty_months,OLD.warranty_start_date,OLD.warranty_end_date,OLD.warranty_provider,OLD.purchase_batch_id)
    AND EXISTS (SELECT 1 FROM ast_purchase_batch WHERE id=OLD.purchase_batch_id AND state<>'draft') THEN
    RAISE EXCEPTION 'submitted terms are frozen' USING ERRCODE='23514'; END IF;
 ELSIF NEW.acquisition_cents IS DISTINCT FROM OLD.acquisition_cents THEN
    RAISE EXCEPTION 'acquisition cost is frozen' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER procurement_batch_guard BEFORE UPDATE ON ast_purchase_batch FOR EACH ROW EXECUTE FUNCTION procurement_guard();
CREATE TRIGGER procurement_line_guard BEFORE UPDATE ON ast_purchase_line FOR EACH ROW EXECUTE FUNCTION procurement_guard();
CREATE TRIGGER procurement_cost_guard BEFORE UPDATE ON ast_device FOR EACH ROW EXECUTE FUNCTION procurement_guard();
