ALTER TABLE mon_metric_floor ADD COLUMN removed_chunks bigint NOT NULL DEFAULT 0,
 ADD COLUMN cleaned_at timestamptz;
CREATE TABLE mon_metric_storage (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 at timestamptz NOT NULL,
 tier text NOT NULL REFERENCES mon_metric_floor(tier),
 bytes bigint NOT NULL,
 chunks bigint NOT NULL,
 compressed bigint NOT NULL,
 before_bytes bigint NOT NULL,
 after_bytes bigint NOT NULL,
 UNIQUE(at,tier)
);
CREATE TABLE mon_metric_maintenance (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 singleton boolean NOT NULL UNIQUE DEFAULT true CHECK(singleton),
 checked_at timestamptz NOT NULL,
 pending bigint NOT NULL,
 oldest timestamptz,
 refresh_failed boolean NOT NULL,
 maintenance_at timestamptz,
 maintenance_failed boolean NOT NULL,
 sample_failed boolean NOT NULL
);
