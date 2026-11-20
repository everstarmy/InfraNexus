package bootstrap

import "gorm.io/gorm"

const migrationSupplierDeviceModels = "20261119_v15_supplier_device_models"

func migrateSupplierDeviceModels(tx *gorm.DB) error {
	return tx.Exec(`
CREATE TABLE ast_supplier_device_model (
    id uuid PRIMARY KEY,
    supplier_id uuid NOT NULL REFERENCES org_company(id) ON DELETE RESTRICT,
    device_model_id uuid NOT NULL REFERENCES ast_device_model(id) ON DELETE RESTRICT,
    status integer NOT NULL CHECK (status IN (1, 2)),
    note varchar(1024) NOT NULL DEFAULT '',
    version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    UNIQUE (supplier_id, device_model_id)
);
CREATE INDEX ix_supplier_device_model_reverse ON ast_supplier_device_model (device_model_id, supplier_id);
`).Error
}
