-- One physical module per socket, even if the socket serves multiple channels.
ALTER TABLE cab_device_port ADD CONSTRAINT uq_port_device UNIQUE(id,device_id);
CREATE INDEX ix_cab_port_allocation ON cab_device_port(allocation_id) WHERE allocation_id IS NOT NULL;
CREATE TABLE cab_port_module (
 id uuid PRIMARY KEY,
 device_id uuid NOT NULL,
 port_id uuid NOT NULL,
 part_item_id uuid NOT NULL,
 allocation_id uuid NOT NULL UNIQUE,
 valid_from timestamptz NOT NULL,
 valid_until timestamptz,
 FOREIGN KEY(port_id,device_id) REFERENCES cab_device_port(id,device_id),
 FOREIGN KEY(allocation_id,device_id,part_item_id) REFERENCES part_slot_allocation(id,device_id,part_item_id),
 CHECK(valid_until IS NULL OR valid_until>valid_from),
 EXCLUDE USING gist (
  cab_host_key(port_id::text,port_id::text,'[]') WITH &&,
  tstzrange(valid_from,valid_until,'[)') WITH &&
 )
);
CREATE UNIQUE INDEX uq_port_module_current ON cab_port_module(port_id) WHERE valid_until IS NULL;
CREATE INDEX ix_port_module_device ON cab_port_module(device_id);
