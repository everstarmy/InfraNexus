ALTER TABLE ast_order_contract ADD COLUMN warranty jsonb;

CREATE TABLE ast_maintenance_contract (
 id uuid PRIMARY KEY, order_id uuid NOT NULL REFERENCES ast_ticket(id),
 registered_at timestamptz NOT NULL, warranty jsonb NOT NULL
);
CREATE TABLE ast_device_maintenance_contract (
 device_id uuid NOT NULL REFERENCES ast_device(id), contract_id uuid NOT NULL REFERENCES ast_maintenance_contract(id),
 PRIMARY KEY(device_id,contract_id)
);
ALTER TABLE ast_device ADD COLUMN current_maintenance_contract_id uuid;
ALTER TABLE ast_device ADD FOREIGN KEY(id,current_maintenance_contract_id)
 REFERENCES ast_device_maintenance_contract(device_id,contract_id);

-- An applied warranty action is historical evidence. A draft or an approval alone is not.
CREATE TEMP TABLE migration_device_contracts ON COMMIT DROP AS
 SELECT resource_id AS device_id, (a.after->>'order_id')::uuid AS order_id,
 a.after->'warranty' AS warranty, created_at, id AS action_id,
 first_value(id) OVER (PARTITION BY a.after->>'order_id',a.after->'warranty' ORDER BY created_at,id) AS contract_id
 FROM ast_asset_action a WHERE kind='device_warranty_change' AND a.after ? 'order_id' AND a.after ? 'warranty';
INSERT INTO ast_maintenance_contract SELECT DISTINCT ON(contract_id) contract_id,order_id,created_at,warranty
 FROM migration_device_contracts ORDER BY contract_id,created_at,action_id;
INSERT INTO ast_device_maintenance_contract SELECT DISTINCT device_id,contract_id FROM migration_device_contracts;
UPDATE ast_device d SET current_maintenance_contract_id=h.contract_id FROM
 (SELECT DISTINCT ON(device_id) device_id,contract_id FROM migration_device_contracts ORDER BY device_id,created_at DESC,action_id DESC) h WHERE d.id=h.device_id;

-- Each purchase document keeps its own term. Older clients and files use the signed order line.
CREATE VIEW device_purchase_contracts AS
 SELECT d.id AS device_id,c.id,c.purchase_batch_id AS source_id,c.revision,c.filename,c.created_at,
 c.kind,b.contract_no AS number, c.id=b.submitted_contract_id AS signed,
 c.warranty IS NOT NULL AS explicit_terms,
 coalesce(c.warranty, (SELECT older.warranty FROM ast_order_contract older WHERE c.kind='supplement'
 AND older.purchase_batch_id=b.id AND older.revision<c.revision AND older.warranty IS NOT NULL
 AND (older.id=b.submitted_contract_id OR older.kind='supplement') ORDER BY older.revision DESC LIMIT 1), jsonb_build_object('months',l.warranty_months,'start_date',l.warranty_start_date,
 'end_date',l.warranty_end_date,'provider',l.warranty_provider,'contract_no',l.warranty_contract_no,'sla',l.warranty_sla)) AS terms,
 (base.accepted_at AT TIME ZONE 'UTC')::date AS accepted_on
 FROM ast_device d JOIN ast_receipt_item i ON i.id=d.source_receipt_item_id
 JOIN ast_purchase_line l ON l.id=i.purchase_line_id JOIN ast_purchase_batch b ON b.id=l.purchase_batch_id
 JOIN ast_order_contract c ON c.purchase_batch_id=b.id JOIN ast_receipt_baseline base ON base.device_id=d.id;

CREATE VIEW device_purchase_periods AS
 SELECT p.*, terms || jsonb_build_object('start_date',accepted_on,
 'end_date',(accepted_on+make_interval(months=>(terms->>'months')::int))::date) AS warranty
 FROM device_purchase_contracts p WHERE coalesce((terms->>'months')::int,0)>0
 UNION ALL SELECT p.*,terms FROM device_purchase_contracts p WHERE coalesce((terms->>'months')::int,0)=0;

CREATE VIEW device_contract_history AS
 SELECT p.device_id,p.id,p.source_id,p.number,'purchase'::text AS category,p.kind,p.revision,p.created_at,p.warranty,
 d.current_maintenance_contract_id IS NULL AND (p.signed OR (p.kind='supplement' AND p.explicit_terms)) AND
 NOT EXISTS(SELECT 1 FROM ast_order_contract newer WHERE newer.purchase_batch_id=p.source_id AND newer.kind='supplement'
 AND newer.warranty IS NOT NULL AND newer.revision>p.revision) AS current
 FROM device_purchase_periods p JOIN ast_device d ON d.id=p.device_id
 UNION ALL
 SELECT l.device_id,c.id,c.order_id,coalesce(c.warranty->>'contract_no',''),'maintenance','maintenance',1,c.registered_at,c.warranty,
 d.current_maintenance_contract_id=c.id FROM ast_device_maintenance_contract l JOIN ast_maintenance_contract c ON c.id=l.contract_id
 JOIN ast_device d ON d.id=l.device_id;

CREATE FUNCTION refresh_purchase_period() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE doc uuid; device uuid;
BEGIN
 IF TG_TABLE_NAME='ast_order_contract' THEN
  IF NEW.kind<>'supplement' OR NEW.warranty IS NULL THEN RETURN NEW; END IF;
  doc:=NEW.id;
 ELSE device:=NEW.device_id;
 END IF;
 UPDATE ast_device d SET warranty_months=coalesce((p.warranty->>'months')::int,0),
 warranty_start_date=(p.warranty->>'start_date')::date,warranty_end_date=(p.warranty->>'end_date')::date,
 warranty_provider=coalesce(p.warranty->>'provider',''),warranty_contract_no=coalesce(p.warranty->>'contract_no',''),
 warranty_sla=coalesce(p.warranty->>'sla',''),version=d.version+CASE WHEN doc IS NULL THEN 0 ELSE 1 END
 FROM device_contract_history p WHERE p.device_id=d.id AND p.category='purchase' AND p.current
 AND d.current_maintenance_contract_id IS NULL AND ((p.id=doc) OR (p.device_id=device));
 RETURN NEW;
END $$;
CREATE TRIGGER device_purchase_period_after_receipt AFTER INSERT ON ast_receipt_baseline FOR EACH ROW EXECUTE FUNCTION refresh_purchase_period();
CREATE TRIGGER device_purchase_period_after_supplement AFTER INSERT ON ast_order_contract FOR EACH ROW EXECUTE FUNCTION refresh_purchase_period();
