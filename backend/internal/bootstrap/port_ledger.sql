CREATE TABLE cab_port_record (
 id uuid PRIMARY KEY,
 termination_id uuid NOT NULL REFERENCES cab_termination(id),
 version bigint NOT NULL CHECK (version>0),
 wwpn varchar(16) NOT NULL CHECK (wwpn='' OR wwpn ~ '^[0-9A-F]{16}$'),
 mac varchar(12) NOT NULL CHECK (mac='' OR mac ~ '^[0-9A-F]{12}$'),
 module_sn varchar(128) NOT NULL,
 link_state text NOT NULL CHECK (link_state IN ('unknown','up','down')),
 license_state text NOT NULL CHECK (license_state IN ('unknown','licensed','unlicensed')),
 occupancy text NOT NULL CHECK (occupancy IN ('unknown','occupied','free')),
 reservation text NOT NULL CHECK (reservation IN ('unknown','reserved','unreserved')),
 source varchar(128) NOT NULL CHECK (btrim(source)<>''),
 observed_at timestamptz NOT NULL,
 recorded_at timestamptz NOT NULL,
 recorded_by uuid NOT NULL REFERENCES users(id),
 UNIQUE(termination_id,version)
);
