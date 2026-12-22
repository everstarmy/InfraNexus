ALTER TABLE mon_poll_task ADD COLUMN address_id uuid REFERENCES ipam_ip_address(id);
CREATE INDEX mon_last_path ON mon_poll_task(endpoint_id,version,finished_at DESC)
 WHERE state='succeeded' AND address_id IS NOT NULL;
CREATE TABLE mon_sample (
 id uuid PRIMARY KEY,
 device_id uuid NOT NULL REFERENCES ast_device(id),
 capability text NOT NULL,
 task_id uuid NOT NULL REFERENCES mon_poll_task(id),
 observed_at timestamptz NOT NULL,
 UNIQUE(device_id,capability)
);
CREATE TABLE mon_fos_event (
 id uuid PRIMARY KEY,
 device_id uuid NOT NULL REFERENCES ast_device(id),
 task_id uuid NOT NULL REFERENCES mon_poll_task(id),
 observed_at timestamptz NOT NULL,
 fid int NOT NULL,
 sequence bigint NOT NULL,
 code text NOT NULL,
 severity text NOT NULL,
 message text NOT NULL,
 UNIQUE(device_id,observed_at,fid,sequence,code)
);
