CREATE VIEW active_device_renewals AS
SELECT DISTINCT (item->>'device_id')::uuid AS device_id, o.id AS order_id, o.created_at, o.state
FROM ast_ticket o
JOIN ast_ticket_task t ON t.order_id=o.id
CROSS JOIN LATERAL jsonb_array_elements(t.payload->'items') item
WHERE t.task_type='device.warranty' AND t.state<>'canceled'
AND o.state IN ('draft','submitted','approved','executing','acceptance_pending');
