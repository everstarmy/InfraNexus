CREATE TABLE cab_odf_frame (
 id uuid PRIMARY KEY, code text NOT NULL, name text NOT NULL, kind text NOT NULL CHECK(kind IN ('odf','panel')),
 room_id uuid NOT NULL REFERENCES dc_location(uid), rack_id uuid REFERENCES dc_location(uid),
 trays integer NOT NULL CHECK(trays BETWEEN 1 AND 48), ports_per_tray integer NOT NULL CHECK(ports_per_tray BETWEEN 1 AND 96),
 connector text NOT NULL, lanes integer NOT NULL CHECK(lanes IN (1,2,8,12,24)),
 created_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL REFERENCES users(id)
);
CREATE UNIQUE INDEX uq_cab_frame_code ON cab_odf_frame(lower(code));
CREATE TABLE cab_odf_port (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),frame_id uuid NOT NULL REFERENCES cab_odf_frame(id),
 tray_no integer NOT NULL,port_no integer NOT NULL, version bigint NOT NULL DEFAULT 1,
 UNIQUE(frame_id,tray_no,port_no)
);
-- One ODF termination per pluggable face. Lanes are addressed inside that plug.
ALTER TABLE cab_termination ALTER COLUMN device_port_id DROP NOT NULL,
 DROP CONSTRAINT cab_termination_side_check,
 ADD COLUMN odf_port_id uuid REFERENCES cab_odf_port(id),
 ADD UNIQUE(odf_port_id,side);
ALTER TABLE cab_termination ADD CHECK(
 (device_port_id IS NOT NULL AND odf_port_id IS NULL AND side='device') OR
 (device_port_id IS NULL AND odf_port_id IS NOT NULL AND side IN ('front','rear') AND channel=1 AND port_index IS NULL));
CREATE TABLE cab_internal_link (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), from_id uuid NOT NULL REFERENCES cab_termination(id),
 to_id uuid NOT NULL REFERENCES cab_termination(id),from_lane integer NOT NULL,to_lane integer NOT NULL,
 polarity text NOT NULL CHECK(polarity IN ('straight','reverse')),evidence text NOT NULL CHECK(btrim(evidence)<>''),
 valid_from timestamptz NOT NULL DEFAULT now(),valid_until timestamptz,created_by uuid NOT NULL REFERENCES users(id),
 CHECK(from_id<>to_id AND from_lane>0 AND to_lane>0)
);
CREATE UNIQUE INDEX uq_cab_internal_in ON cab_internal_link(from_id,from_lane) WHERE valid_until IS NULL;
CREATE UNIQUE INDEX uq_cab_internal_out ON cab_internal_link(to_id,to_lane) WHERE valid_until IS NULL;
CREATE TABLE cab_cable (
 version bigint NOT NULL DEFAULT 1,evidence text NOT NULL DEFAULT '',
 id uuid PRIMARY KEY,code text NOT NULL,kind text NOT NULL CHECK(kind IN ('patch','trunk')),
 media text NOT NULL, length_m numeric(10,2) NOT NULL CHECK(length_m>0),
 core_count integer NOT NULL CHECK(core_count BETWEEN 1 AND 288),
 connector_a text NOT NULL,connector_b text NOT NULL,width_a integer NOT NULL,width_b integer NOT NULL,
 polarity text NOT NULL CHECK(polarity IN ('unknown','straight','reverse')),
 created_at timestamptz NOT NULL DEFAULT now(),created_by uuid NOT NULL REFERENCES users(id),
 CHECK(width_a>0 AND width_b>0 AND core_count%width_a=0 AND core_count%width_b=0)
);
CREATE UNIQUE INDEX uq_cab_cable_code ON cab_cable(lower(code));
CREATE TABLE cab_cable_end (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), cable_id uuid NOT NULL REFERENCES cab_cable(id),
 side text NOT NULL CHECK(side IN ('A','B')), plug_no integer NOT NULL, connector text NOT NULL,
 first_lane integer NOT NULL, lanes integer NOT NULL, version bigint NOT NULL DEFAULT 1,
 UNIQUE(cable_id,side,plug_no)
);
CREATE TABLE cab_fiber_core (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),cable_id uuid NOT NULL REFERENCES cab_cable(id),core_no integer NOT NULL,
 a_channel integer NOT NULL,b_channel integer,pair_no integer,
 UNIQUE(cable_id,core_no),UNIQUE(cable_id,a_channel),UNIQUE(cable_id,b_channel)
);
CREATE TABLE cab_connection (
 id uuid PRIMARY KEY, end_id uuid NOT NULL REFERENCES cab_cable_end(id),termination_id uuid NOT NULL REFERENCES cab_termination(id),
 connected_at timestamptz NOT NULL DEFAULT clock_timestamp(),connected_by uuid NOT NULL REFERENCES users(id),
 evidence text NOT NULL CHECK(btrim(evidence)<>''), disconnected_at timestamptz,disconnected_by uuid REFERENCES users(id),removal_note text,
 CHECK((disconnected_at IS NULL AND disconnected_by IS NULL AND removal_note IS NULL) OR
 (disconnected_at IS NOT NULL AND disconnected_at>=connected_at AND disconnected_by IS NOT NULL AND removal_note IS NOT NULL AND btrim(removal_note)<>''))
);
CREATE UNIQUE INDEX uq_cab_plug ON cab_connection(end_id) WHERE disconnected_at IS NULL;
CREATE UNIQUE INDEX uq_cab_face ON cab_connection(termination_id) WHERE disconnected_at IS NULL;
CREATE INDEX ix_cab_connection_history ON cab_connection(connected_at DESC);
CREATE VIEW cab_face_view AS
 SELECT t.id,t.side,p.id port_id,p.frame_id,p.tray_no,p.port_no,p.version,f.connector,f.lanes,
 concat_ws(' / ',f.code,'盘'||p.tray_no,'口'||p.port_no,CASE t.side WHEN 'front' THEN '前' ELSE '后' END) label,
 coalesce(l.polarity,'unknown') polarity,l.evidence,NULL::uuid device_id,NULL::uuid device_port_id,true active
 FROM cab_termination t JOIN cab_odf_port p ON p.id=t.odf_port_id JOIN cab_odf_frame f ON f.id=p.frame_id
 LEFT JOIN cab_internal_link l ON ((l.from_id=t.id AND l.from_lane=1) OR (l.to_id=t.id AND l.to_lane=1)) AND l.valid_until IS NULL
 UNION ALL
 SELECT t.id,t.side,NULL,NULL,NULL,NULL,p.version,coalesce(nullif(rev.spec->>'connector',''),p.connector_type),1,
 concat_ws(' / ',d.asset_code,d.serial_number,p.slot_key,p.port_name),'unknown',NULL,d.id,p.id,p.valid_until IS NULL
 FROM cab_termination t JOIN cab_device_port p ON p.id=t.device_port_id JOIN ast_device d ON d.id=p.device_id
 LEFT JOIN cab_port_module pm ON pm.port_id=p.id AND pm.valid_until IS NULL
 LEFT JOIN part_item mod ON mod.id=pm.part_item_id
 LEFT JOIN part_model_revision rev ON rev.id=mod.part_model_revision_id
 WHERE t.channel=1;
CREATE VIEW cab_end_view AS
 SELECT e.*,c.code,c.kind,c.media,c.code||' / '||e.side||e.plug_no AS label FROM cab_cable_end e JOIN cab_cable c ON c.id=e.cable_id;
