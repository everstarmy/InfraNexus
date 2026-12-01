CREATE TABLE ast_device_purchase_contract (
 device_id uuid NOT NULL REFERENCES ast_device(id),
 purchase_batch_id uuid NOT NULL REFERENCES ast_purchase_batch(id),
 PRIMARY KEY(device_id,purchase_batch_id)
);
CREATE INDEX device_purchase_contract_batch ON ast_device_purchase_contract(purchase_batch_id,device_id);

-- Legacy orders may have different terms per line. Only reuse a line term on
-- unrelated devices when all lines agree; a missing term is represented by {}.
CREATE VIEW common_purchase_warranty AS
 SELECT purchase_batch_id,CASE WHEN count(DISTINCT terms)=1 THEN (jsonb_agg(terms)->0) ELSE '{}'::jsonb END AS terms
 FROM (SELECT purchase_batch_id,jsonb_build_object('months',warranty_months,'start_date',warranty_start_date,
 'end_date',warranty_end_date,'provider',warranty_provider,'contract_no',warranty_contract_no,'sla',warranty_sla) AS terms
 FROM ast_purchase_line) lines GROUP BY purchase_batch_id;

-- Keep the receipt relationship immutable. Additional contracts cover the device without changing its purchase order.
ALTER VIEW device_purchase_contracts RENAME TO receipt_purchase_contracts;
CREATE VIEW device_purchase_contracts AS
 SELECT * FROM receipt_purchase_contracts
 UNION ALL
 SELECT l.device_id,c.id,b.id,c.revision,c.filename,c.created_at,c.kind,b.contract_no,
 c.id=b.submitted_contract_id AND (c.warranty IS NOT NULL OR legacy.terms->>'start_date' IS NOT NULL OR coalesce((legacy.terms->>'months')::int,0)>0),
 c.warranty IS NOT NULL,coalesce(c.warranty,legacy.terms,'{}'::jsonb),
 (base.accepted_at AT TIME ZONE 'UTC')::date
 FROM ast_device_purchase_contract l JOIN ast_purchase_batch b ON b.id=l.purchase_batch_id
 JOIN ast_order_contract c ON c.purchase_batch_id=b.id JOIN ast_receipt_baseline base ON base.device_id=l.device_id
 LEFT JOIN common_purchase_warranty legacy ON legacy.purchase_batch_id=b.id AND c.warranty IS NULL;

CREATE OR REPLACE VIEW device_purchase_periods AS
 SELECT p.*,CASE WHEN coalesce((terms->>'months')::int,0)>0 THEN terms || jsonb_build_object(
 'start_date',accepted_on,'end_date',(accepted_on+make_interval(months=>(terms->>'months')::int))::date)
 ELSE terms END AS warranty
 FROM device_purchase_contracts p;

CREATE OR REPLACE VIEW device_contract_history AS
 SELECT p.device_id,p.id,p.source_id,p.number,'purchase'::text AS category,p.kind,p.revision,p.created_at,p.warranty,
 d.current_maintenance_contract_id IS NULL AND p.eligible AND p.priority=1 AS current
 FROM (
 SELECT v.*,row_number() OVER(PARTITION BY device_id ORDER BY eligible DESC,created_at DESC,revision DESC,id DESC) AS priority
 FROM (SELECT p.*, (signed OR (kind='supplement' AND explicit_terms)) AS eligible FROM device_purchase_periods p) v
 ) p JOIN ast_device d ON d.id=p.device_id
 UNION ALL
 SELECT l.device_id,c.id,c.order_id,coalesce(c.warranty->>'contract_no',''),'maintenance','maintenance',1,c.registered_at,c.warranty,
 d.current_maintenance_contract_id=c.id FROM ast_device_maintenance_contract l JOIN ast_maintenance_contract c ON c.id=l.contract_id
 JOIN ast_device d ON d.id=l.device_id;

CREATE VIEW available_device_contracts AS
 SELECT b.id,'purchase'::text AS category,b.contract_no AS number,b.number AS source_number,coalesce(c.warranty,legacy.terms,'{}'::jsonb) AS warranty,c.created_at
 FROM ast_purchase_batch b JOIN LATERAL
 (SELECT doc.warranty,doc.created_at FROM ast_order_contract doc WHERE doc.purchase_batch_id=b.id
 AND (doc.id=b.submitted_contract_id OR doc.kind='supplement')
 ORDER BY (doc.warranty IS NOT NULL) DESC,doc.revision DESC LIMIT 1) c ON true
 LEFT JOIN common_purchase_warranty legacy ON legacy.purchase_batch_id=b.id AND c.warranty IS NULL WHERE b.submitted_contract_id IS NOT NULL
 UNION ALL SELECT c.id,'maintenance',coalesce(c.warranty->>'contract_no',''),t.number,c.warranty,c.registered_at
 FROM ast_maintenance_contract c JOIN ast_ticket t ON t.id=c.order_id;
