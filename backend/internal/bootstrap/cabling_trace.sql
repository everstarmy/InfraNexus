CREATE TABLE cab_cable_mapping (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 cable_id uuid NOT NULL REFERENCES cab_cable(id),
 version bigint NOT NULL, polarity text NOT NULL, evidence text NOT NULL,
 valid_from timestamptz NOT NULL, UNIQUE(cable_id,version)
);
CREATE INDEX ix_cab_mapping_at ON cab_cable_mapping(cable_id,valid_from DESC,version DESC);
-- A previously edited cable has no reliable polarity before this migration.
INSERT INTO cab_cable_mapping(cable_id,version,polarity,evidence,valid_from)
 SELECT id,version,polarity,evidence,CASE WHEN version=1 THEN created_at ELSE statement_timestamp() END FROM cab_cable;
CREATE FUNCTION cab_record_mapping() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 INSERT INTO cab_cable_mapping(cable_id,version,polarity,evidence,valid_from)
 VALUES (NEW.id,NEW.version,NEW.polarity,NEW.evidence,CASE WHEN TG_OP='INSERT' THEN NEW.created_at ELSE clock_timestamp() END);
 RETURN NEW;
END $$;
CREATE TRIGGER cab_mapping_history AFTER INSERT OR UPDATE OF polarity ON cab_cable
 FOR EACH ROW EXECUTE FUNCTION cab_record_mapping();
CREATE INDEX ix_cab_connection_face_time ON cab_connection(termination_id,connected_at);
CREATE INDEX ix_cab_connection_end_time ON cab_connection(end_id,connected_at);
CREATE INDEX ix_cab_link_from_time ON cab_internal_link(from_id,from_lane,valid_from);
CREATE INDEX ix_cab_link_to_time ON cab_internal_link(to_id,to_lane,valid_from);
ALTER TABLE cab_odf_frame ALTER COLUMN created_at SET DEFAULT clock_timestamp();
ALTER TABLE cab_cable ALTER COLUMN created_at SET DEFAULT clock_timestamp();
