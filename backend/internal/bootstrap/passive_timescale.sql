CREATE TABLE mon_passive_record (
 id uuid NOT NULL, received timestamptz NOT NULL, protocol text NOT NULL,node uuid NOT NULL,
 revision uuid NOT NULL,space text NOT NULL,source text NOT NULL,device uuid,status text NOT NULL,
 sample jsonb NOT NULL,analysis jsonb NOT NULL,PRIMARY KEY(id,received)
);
SELECT public.create_hypertable('mon_passive_record','received',chunk_time_interval=>interval '1 day');
CREATE INDEX mon_passive_search ON mon_passive_record(protocol,node,received DESC);
CREATE INDEX mon_passive_device ON mon_passive_record(device,received DESC);
CREATE INDEX mon_passive_source ON mon_passive_record(source,received DESC);
CREATE TABLE mon_passive_event (
 id uuid NOT NULL,received timestamptz NOT NULL, record_id uuid NOT NULL, device uuid NOT NULL,
 node uuid NOT NULL, event jsonb NOT NULL,PRIMARY KEY(id,received)
);
SELECT public.create_hypertable('mon_passive_event','received',chunk_time_interval=>interval '1 day');
CREATE INDEX mon_event_device ON mon_passive_event(device,received DESC);
SELECT public.add_retention_policy('mon_passive_record',interval '90 days');
SELECT public.add_retention_policy('mon_passive_event',interval '180 days');
