ALTER TABLE ast_warranty_repair
 ADD COLUMN promised_date date,
 ADD COLUMN follower_id uuid REFERENCES users(id),
 ADD COLUMN contact_note text NOT NULL DEFAULT '',
 ADD COLUMN contacted_at timestamptz,
 ADD COLUMN received_at timestamptz;

UPDATE ast_warranty_repair w SET received_at = e.recorded_at
FROM part_movement_event e
WHERE e.part_item_id = w.received_id AND e.event_type = 'warranty_replenish';

CREATE VIEW disk_repair_report_detail AS
SELECT w.id, w.created_at, to_char(w.created_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM') AS month,
 m.id AS model_id, m.part_no, m.name AS model_name,
 coalesce(wh.id::text,'direct') AS warehouse_key, coalesce(wh.name,'厂商直供') AS warehouse_name,
 w.vendor, w.order_id, t.number AS order_number, coalesce(p.serial_number,p.internal_code) AS failed_label,
 w.supply, w.received_id IS NOT NULL AS replenished,
 extract(epoch FROM (w.received_at-w.created_at))/3600.0 AS hours
FROM ast_warranty_repair w
JOIN ast_ticket t ON t.id=w.order_id
JOIN part_item p ON p.id=w.failed_id
JOIN part_model_revision rev ON rev.id=p.part_model_revision_id
JOIN part_model m ON m.id=rev.model_id AND m.kind='disk'
LEFT JOIN ast_custody_location l ON l.id=w.restock_location_id
LEFT JOIN dc_bin b ON b.id=l.bin_id
LEFT JOIN dc_shelf s ON s.id=b.shelf_id
LEFT JOIN dc_warehouse wh ON wh.id=coalesce(l.warehouse_id,s.warehouse_id);

CREATE VIEW disk_repair_report_summary AS
SELECT min(id::text)::uuid AS id, max(created_at) AS created_at, month, model_id, model_name, part_no,
 warehouse_key, warehouse_name, vendor, count(*) AS failures,
 count(*) FILTER (WHERE supply='stock') AS advances,
 count(*) FILTER (WHERE replenished) AS replenished_count,
 round(avg(hours),2) AS average_hours
FROM disk_repair_report_detail
GROUP BY month,model_id,model_name,part_no,warehouse_key,warehouse_name,vendor;
