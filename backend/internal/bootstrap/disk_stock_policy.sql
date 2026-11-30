CREATE TABLE part_stock_policy (
    id uuid PRIMARY KEY, version bigint NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL,
    model_id uuid NOT NULL REFERENCES part_model(id),
    location_id uuid NOT NULL REFERENCES ast_custody_location(id),
    minimum integer NOT NULL CHECK (minimum BETWEEN 0 AND 1000000),
    UNIQUE (model_id, location_id)
);

CREATE INDEX ix_stock_policy_stored_location ON part_current_placement(custody_location_id, part_item_id)
WHERE kind = 'stored';
CREATE INDEX ix_stock_policy_pending_location ON ast_warranty_repair(restock_location_id, installed_id)
WHERE supply = 'stock' AND received_id IS NULL;

CREATE VIEW part_stock_policy_balance AS
SELECT policy.*, model.part_no, model.name AS model_name,
       concat_ws(' / ', warehouse.name, shelf.name, bin.name) AS location_name,
       stock.available, debt.outstanding,
       greatest(0, policy.minimum - stock.available) AS shortage,
       policy.minimum > stock.available AS low
FROM part_stock_policy policy
JOIN part_model model ON model.id = policy.model_id
JOIN ast_custody_location loc ON loc.id = policy.location_id
JOIN dc_bin bin ON bin.id = loc.bin_id
JOIN dc_shelf shelf ON shelf.id = bin.shelf_id
JOIN dc_warehouse warehouse ON warehouse.id = shelf.warehouse_id
CROSS JOIN LATERAL (
    SELECT count(*) AS available
    FROM part_current_placement place
    JOIN part_item p ON p.id = place.part_item_id
    JOIN part_model_revision rev ON rev.id = p.part_model_revision_id
    WHERE place.custody_location_id = policy.location_id AND rev.model_id = policy.model_id
      AND place.kind = 'stored' AND p.quality_state = 'usable'
      AND NOT EXISTS (SELECT 1 FROM ast_ticket_part_claim c WHERE c.part_id = p.id)
) stock
CROSS JOIN LATERAL (
    SELECT count(*) AS outstanding
    FROM ast_warranty_repair w
    JOIN part_item p ON p.id = w.installed_id
    JOIN part_model_revision rev ON rev.id = p.part_model_revision_id
    WHERE w.restock_location_id = policy.location_id AND rev.model_id = policy.model_id
      AND w.supply = 'stock' AND w.received_id IS NULL
) debt;
