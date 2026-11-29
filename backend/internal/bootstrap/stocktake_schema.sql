CREATE TABLE ast_disk_stocktake (
 id uuid PRIMARY KEY, version bigint NOT NULL DEFAULT 1, created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL,
 number text NOT NULL UNIQUE, state text NOT NULL CHECK(state IN ('open','counted','reviewed')),
 warehouse_id uuid NOT NULL REFERENCES dc_warehouse(id), bin_id uuid REFERENCES dc_bin(id), location_name text NOT NULL,
 created_by uuid NOT NULL REFERENCES users(id), reviewed_by uuid REFERENCES users(id), reviewed_at timestamptz, finished_at timestamptz,
 order_id uuid UNIQUE REFERENCES ast_ticket(id), snapshot jsonb NOT NULL, opening_debt jsonb NOT NULL, review jsonb NOT NULL,
 CHECK ((state='open')=(finished_at IS NULL)),
 CHECK ((state='reviewed')=(reviewed_by IS NOT NULL) AND (reviewed_by IS NULL)=(reviewed_at IS NULL)),
 CHECK (order_id IS NULL OR state='reviewed')
);
CREATE TABLE ast_disk_count_scan (
 id uuid PRIMARY KEY, version bigint NOT NULL DEFAULT 1, created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL,
 count_id uuid NOT NULL REFERENCES ast_disk_stocktake(id), part_id uuid REFERENCES part_item(id), label text NOT NULL,
 status text NOT NULL CHECK(status IN ('present','misplaced','unknown')), operator_id uuid NOT NULL REFERENCES users(id),
 CHECK ((status='unknown')=(part_id IS NULL)),
 UNIQUE(count_id,part_id), UNIQUE(count_id,label)
);

ALTER TABLE ast_ticket ADD COLUMN stocktake_id uuid UNIQUE REFERENCES ast_disk_stocktake(id);
CREATE INDEX ix_disk_stocktake_created ON ast_disk_stocktake(created_at DESC,id DESC);
CREATE INDEX ix_stocktake_part_code ON part_item(upper(internal_code));
CREATE INDEX ix_stocktake_part_sn ON part_item(normalized_sn) WHERE normalized_sn IS NOT NULL;
