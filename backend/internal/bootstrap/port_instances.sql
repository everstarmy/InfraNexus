-- A singleton text range lets GiST compare host keys without installing extensions.
CREATE TYPE cab_host_key AS RANGE (subtype = text, collation = "C");
ALTER TABLE part_slot_allocation ADD CONSTRAINT uq_port_installation UNIQUE (id,device_id,part_item_id);
CREATE TABLE cab_device_port (
 id uuid PRIMARY KEY,
 device_id uuid NOT NULL REFERENCES ast_device(id),
 part_item_id uuid REFERENCES part_item(id),
 allocation_id uuid,
 slot_key varchar(64),
 device_revision_id uuid REFERENCES ast_device_model_revision(id),
 part_revision_id uuid REFERENCES part_model_revision(id),
 port_name varchar(64) NOT NULL CHECK (btrim(port_name)<>''),
 protocol varchar(64) NOT NULL,
 connector_type varchar(64) NOT NULL,
 speed_bps bigint NOT NULL CHECK (speed_bps>0),
 version bigint NOT NULL DEFAULT 1 CHECK (version>0),
 valid_from timestamptz NOT NULL,
 valid_until timestamptz,
 created_by uuid NOT NULL REFERENCES users(id),
 FOREIGN KEY (allocation_id,device_id,part_item_id) REFERENCES part_slot_allocation(id,device_id,part_item_id),
 CHECK (valid_until IS NULL OR valid_until>valid_from),
 CHECK ((part_item_id IS NULL AND allocation_id IS NULL AND slot_key IS NULL AND device_revision_id IS NOT NULL AND part_revision_id IS NULL)
 OR (part_item_id IS NOT NULL AND allocation_id IS NOT NULL AND slot_key IS NOT NULL AND btrim(slot_key)<>'' AND device_revision_id IS NULL AND part_revision_id IS NOT NULL)),
 CONSTRAINT cab_port_host_period EXCLUDE USING gist (
   cab_host_key(coalesce(part_item_id,device_id)::text || ':' || lower(port_name),
                coalesce(part_item_id,device_id)::text || ':' || lower(port_name),'[]') WITH &&,
   tstzrange(valid_from,valid_until,'[)') WITH &&
 )
);
CREATE INDEX ix_cab_port_device ON cab_device_port(device_id,valid_until);
CREATE INDEX ix_cab_port_part ON cab_device_port(part_item_id) WHERE part_item_id IS NOT NULL;
CREATE TABLE cab_termination (
 id uuid PRIMARY KEY,
 device_port_id uuid NOT NULL REFERENCES cab_device_port(id),
 side varchar(16) NOT NULL DEFAULT 'device' CHECK (side='device'),
 channel integer NOT NULL CHECK(channel BETWEEN 1 AND 64),
 number varchar(64) NOT NULL CHECK (btrim(number)<>''),
 port_index integer CHECK(port_index>=0),
 version bigint NOT NULL DEFAULT 1 CHECK(version>0),
 UNIQUE(device_port_id,side,channel),
 UNIQUE(device_port_id,port_index)
);
CREATE UNIQUE INDEX ux_cab_termination_number ON cab_termination(device_port_id,lower(number));
