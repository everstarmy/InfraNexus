-- The local executor is provisioned once, without enabling any device.
CREATE TABLE mon_executor (
    id uuid PRIMARY KEY,
    kind text NOT NULL CHECK (kind IN ('center','satellite')),
    name varchar(128) NOT NULL CHECK (btrim(name) <> ''),
    registration_status text NOT NULL CHECK (registration_status IN ('pending','approved','disabled','revoked')),
    public_key_fingerprint text UNIQUE,
    version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
    last_heartbeat_at timestamptz,
    lease_seconds integer CHECK (lease_seconds > 0),
    CHECK (kind <> 'satellite' OR nullif(btrim(public_key_fingerprint),'') IS NOT NULL)
);
CREATE UNIQUE INDEX mon_one_center ON mon_executor(kind) WHERE kind = 'center';
INSERT INTO mon_executor(id,kind,name,registration_status)
VALUES (gen_random_uuid(),'center','中心','approved');

CREATE TABLE mon_credential (
    id uuid PRIMARY KEY,
    name varchar(128) NOT NULL CHECK (btrim(name) <> ''),
    kind text NOT NULL CHECK (kind IN ('password','token','snmp_community','snmp_usm')),
    encrypted_payload text CHECK (encrypted_payload <> ''),
    version bigint NOT NULL CHECK (version > 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    revoked_at timestamptz,
    CHECK ((revoked_at IS NULL) = (encrypted_payload IS NOT NULL))
);
CREATE UNIQUE INDEX mon_live_credential_name ON mon_credential(lower(name)) WHERE revoked_at IS NULL;
CREATE TABLE mon_credential_change (
    id uuid PRIMARY KEY,
    credential_id uuid NOT NULL REFERENCES mon_credential(id),
    version bigint NOT NULL CHECK (version > 0),
    actor_id uuid NOT NULL,
    operation text NOT NULL CHECK (operation IN ('create','rotate','revoke')),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (credential_id, version)
);

-- Only registered native drivers may be referenced. Mapping is explicit.
CREATE TABLE mon_adapter (
    id uuid PRIMARY KEY,
    code text UNIQUE NOT NULL,
    category text NOT NULL CHECK (category IN ('fc_switch','storage','server')),
    validation_level text NOT NULL CHECK (validation_level IN ('replay','verified'))
);
INSERT INTO mon_adapter(id,code,category,validation_level)
VALUES(gen_random_uuid(),'brocade.fos','fc_switch','replay');
CREATE TABLE mon_model_adapter (
    id uuid PRIMARY KEY,
    model_id uuid NOT NULL UNIQUE REFERENCES ast_device_model(id),
    adapter_id uuid NOT NULL REFERENCES mon_adapter(id),
    version bigint NOT NULL DEFAULT 1 CHECK (version > 0)
);
CREATE TABLE mon_endpoint (
    id uuid PRIMARY KEY,
    name varchar(128) NOT NULL CHECK (btrim(name) <> ''),
    executor_id uuid NOT NULL REFERENCES mon_executor(id),
    adapter_id uuid NOT NULL REFERENCES mon_adapter(id),
    credential_id uuid NOT NULL REFERENCES mon_credential(id),
    enabled boolean NOT NULL DEFAULT false,
    failback text NOT NULL DEFAULT 'sticky' CHECK (failback IN ('sticky','immediate','delayed')),
    delay_seconds integer,
    version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
    CHECK ((failback='delayed' AND delay_seconds IS NOT NULL AND delay_seconds>0) OR
           (failback<>'delayed' AND delay_seconds IS NULL))
);
CREATE INDEX mon_endpoint_executor ON mon_endpoint(executor_id);
CREATE INDEX mon_endpoint_credential ON mon_endpoint(credential_id);
CREATE TABLE mon_endpoint_address (
    id uuid PRIMARY KEY,
    endpoint_id uuid NOT NULL REFERENCES mon_endpoint(id),
    ip_address_id uuid NOT NULL REFERENCES ipam_ip_address(id),
    port integer NOT NULL DEFAULT 443 CHECK (port BETWEEN 1 AND 65535),
    priority integer NOT NULL CHECK (priority > 0),
    credential_id uuid REFERENCES mon_credential(id),
    valid_from timestamptz NOT NULL DEFAULT now(),
    valid_until timestamptz CHECK (valid_until > valid_from)
);
CREATE UNIQUE INDEX mon_active_address ON mon_endpoint_address(endpoint_id,ip_address_id,port) WHERE valid_until IS NULL;
CREATE UNIQUE INDEX mon_active_priority ON mon_endpoint_address(endpoint_id,priority) WHERE valid_until IS NULL;
CREATE INDEX mon_override_credential ON mon_endpoint_address(credential_id) WHERE valid_until IS NULL;
-- Physical targets only. Logical systems will have an independent association.
CREATE TABLE mon_endpoint_device (
    id uuid PRIMARY KEY,
    endpoint_id uuid NOT NULL REFERENCES mon_endpoint(id),
    device_id uuid NOT NULL REFERENCES ast_device(id),
    managed boolean NOT NULL DEFAULT false,
    version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
    UNIQUE (endpoint_id,device_id)
);
CREATE INDEX mon_device_endpoints ON mon_endpoint_device(device_id);
