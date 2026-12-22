CREATE TABLE mon_enrollment (
 id uuid PRIMARY KEY,
 node_id uuid NOT NULL,
 generation bigint NOT NULL CHECK (generation>0),
 request_digest text UNIQUE NOT NULL,
 csr bytea NOT NULL,
 ca_fingerprint text NOT NULL,
 key_fingerprint text NOT NULL,
 state text NOT NULL CHECK (state IN ('pending','approved','revoked','rejected')),
 requested_at timestamptz NOT NULL,
 expires_at timestamptz NOT NULL,
 decided_by uuid,
 decided_at timestamptz,
 group_name text,
 networks jsonb,
 certificate bytea,
 revoked_at timestamptz,
 revoked_by uuid,
 UNIQUE(node_id,generation)
);
CREATE UNIQUE INDEX mon_enrollment_current ON mon_enrollment(node_id) WHERE state IN ('pending','approved');
