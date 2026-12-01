CREATE VIEW device_warranty_renewal AS
SELECT d.id AS device_id, h.category, COALESCE(h.number, d.warranty_contract_no) AS number,
 d.warranty_provider AS provider, d.warranty_end_date AS end_date,
 md5(jsonb_build_array(h.category,h.source_contract,COALESCE(h.number,d.warranty_contract_no),d.warranty_provider)::text) AS group_key,
 d.warranty_end_date - (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Shanghai')::date AS remaining_days,
 CASE WHEN d.warranty_end_date IS NULL THEN 'unknown'
      WHEN d.warranty_end_date < (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Shanghai')::date THEN 'expired'
      WHEN d.warranty_end_date <= (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Shanghai')::date + 30 THEN 'expiring'
      ELSE 'covered' END AS bucket
FROM ast_device d
LEFT JOIN (
 SELECT device_id,category,number,CASE WHEN category='purchase' THEN source_id ELSE id END AS source_contract
 FROM device_contract_history WHERE current
) h ON h.device_id=d.id;
