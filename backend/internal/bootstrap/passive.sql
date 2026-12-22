CREATE TABLE mon_passive_policy (
 id uuid PRIMARY KEY,protocol text NOT NULL CHECK(protocol IN ('snmp','syslog')),
 node uuid NOT NULL REFERENCES mon_executor(id),version bigint NOT NULL CHECK(version>0),
 actor uuid NOT NULL,created_at timestamptz NOT NULL,policy jsonb NOT NULL,
 UNIQUE(protocol,node,version)
);
CREATE TABLE mon_passive_receipt (
 id uuid PRIMARY KEY, fingerprint text NOT NULL UNIQUE, received timestamptz NOT NULL,
 duplicates bigint NOT NULL DEFAULT 0
);
CREATE INDEX mon_passive_receipt_at ON mon_passive_receipt(received);
CREATE TABLE mon_passive_quota (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),node uuid NOT NULL,window_start timestamptz NOT NULL,
 count int NOT NULL, UNIQUE(node,window_start)
);
