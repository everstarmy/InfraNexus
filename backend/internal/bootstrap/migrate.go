package bootstrap

import (
	"fmt"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"infranexus/internal/domain"
)

const migrationSecurityRevisionState = "20261022_v01_security_and_revision_state"
const migrationLDAPSyncRequestID = "20261022_v02_ldap_sync_request_id"
const migrationAuthorizationOutboxRetry = "20261022_v03_authorization_outbox_retry"
const migrationLDAPRecoverableTasks = "20261022_v04_ldap_recoverable_tasks"

type migration struct {
	version string
	apply   func(*gorm.DB) error
}

type legacyIndex struct {
	model any
	name  string
}

var migrations = []migration{
	{version: migrationSecurityRevisionState, apply: migrateSecurityRevisionState},
	{version: migrationLDAPSyncRequestID, apply: migrateLDAPSyncRequestID},
	{version: migrationAuthorizationOutboxRetry, apply: migrateAuthorizationOutboxRetry},
	{version: migrationLDAPRecoverableTasks, apply: migrateLDAPRecoverableTasks},
	{version: migrationLocationIPAMVendors, apply: migrateLocationIPAMVendors},
	{version: migrationRetiredIPAMBinding, apply: migrateRetiredIPAMBinding},
	{version: migrationLocationNodes, apply: migrateLocationNodes},
	{version: migrationLocationCutover, apply: migrateLocationCutover},
	{version: migrationLocationTransferRetirement, apply: migrateLocationTransferRetirement},
	{version: migrationManagedTransferRetirement, apply: migrateManagedTransferRetirement},
	{version: migrationLocationParentFixed, apply: migrateLocationParentFixed},
	{version: migrationCompanyProfiles, apply: migrateCompanyProfiles},
	{version: migrationReceiving, apply: migrateReceiving},
	{version: migrationReceivingRevisionOptions, apply: migrateReceivingRevisionOptions},
	{version: migrationSupplierDeviceModels, apply: migrateSupplierDeviceModels},
	{version: "20261120_v16_procurement", apply: migrateProcurement},
	{version: "20261121_v17_quick_receiving", apply: migrateQuickReceiving},
	{version: "20261122_v18_quick_receiving_review", apply: migrateQuickReceivingReview},
	{version: "20261122_v19_mount_work_orders", apply: migrateMountWorkOrders},
	{version: "20261123_v20_device_work_orders", apply: migrateDeviceWorkOrders},
	{version: "20261124_v21_work_order_platform", apply: migrateWorkOrderPlatform},
	{version: "20261125_v22_work_order_workflows", apply: migrateWorkOrderWorkflows},
	{version: "20261125_v23_work_order_dispatch", apply: migrateWorkOrderDispatch},
	{version: "20261125_v24_work_order_notifications_and_auto_exec", apply: migrateWorkOrderNotifications},
	{version: "20261129_v25_warranty_repairs", apply: migrateWarrantyRepairs},
	{version: "20261129_v26_disk_stocktake", apply: migrateStocktakes},
	{version: "20261129_v27_disk_misplacement", apply: func(tx *gorm.DB) error {
		return tx.Exec("ALTER TABLE ast_disk_count_scan ADD COLUMN misplacement jsonb").Error
	}},
	{version: "20261130_v28_disk_stock_policy", apply: migrateDiskStockPolicies},
	{version: "20261130_v29_repair_tracking", apply: migrateRepairTracking},
	{version: "20261130_v30_repair_handling", apply: migrateRepairHandling},
	{version: "20261130_v31_device_contracts", apply: func(tx *gorm.DB) error { return tx.Exec(deviceContractsSchema).Error }},
	{version: "20261201_v32_bulk_device_contracts", apply: func(tx *gorm.DB) error { return tx.Exec(bulkDeviceContractsSchema).Error }},
	{version: "20261201_v33_warranty_renewal", apply: func(tx *gorm.DB) error { return tx.Exec(warrantyRenewalSchema).Error }},
	{version: "20261201_v34_renewal_progress", apply: func(tx *gorm.DB) error { return tx.Exec(renewalProgressSchema).Error }},
	{version: "20261202_v35_equipment_observation", apply: func(tx *gorm.DB) error {
		return tx.Exec(`CREATE TABLE ast_equipment_observation (device_id uuid PRIMARY KEY REFERENCES ast_device(id), observed_at timestamptz NOT NULL, snapshot jsonb NOT NULL)`).Error
	}},
	{version: "20261202_v36_equipment_alert_handling", apply: func(tx *gorm.DB) error {
		return tx.Exec(`CREATE TABLE ast_equipment_alert_handling (
			id uuid PRIMARY KEY,
			device_id uuid NOT NULL REFERENCES ast_device(id) ON DELETE CASCADE,
			fingerprint varchar(64) NOT NULL,
			level varchar(16) NOT NULL,
			subject varchar(256) NOT NULL DEFAULT '',
			message varchar(1024) NOT NULL DEFAULT '',
			status varchar(24) NOT NULL,
			note varchar(1024) NOT NULL DEFAULT '',
			work_order_id uuid NULL,
			handled_by uuid NOT NULL,
			handled_by_name varchar(128) NOT NULL DEFAULT '',
			handled_at timestamptz NOT NULL,
			updated_at timestamptz NOT NULL,
			history jsonb NOT NULL DEFAULT '[]'::jsonb,
			UNIQUE (device_id, fingerprint)
		);
		CREATE INDEX ix_equipment_alert_handling_device ON ast_equipment_alert_handling (device_id, updated_at DESC);`).Error
	}},
	{version: "20261212_v37_receipt_inspection_fields", apply: func(tx *gorm.DB) error {
		return tx.Exec(`ALTER TABLE ast_receipt_item
          ADD COLUMN IF NOT EXISTS inspector_name varchar(128) NOT NULL DEFAULT '',
          ADD COLUMN IF NOT EXISTS inspection_note varchar(1024) NOT NULL DEFAULT '';
          ALTER TABLE ast_receipt_component ADD COLUMN IF NOT EXISTS slot_key varchar(64);
          CREATE UNIQUE INDEX ux_receipt_component_slot ON ast_receipt_component (receipt_item_id, lower(slot_key)) WHERE slot_key IS NOT NULL;`).Error
	}},
	{version: "20261213_v38_brocade_panel", apply: func(tx *gorm.DB) error {
		return tx.Exec(`ALTER TABLE ast_device_model ADD COLUMN brocade_model varchar(16) NOT NULL DEFAULT ''
		    CHECK (brocade_model = '' OR category = 'fc_switch')`).Error
	}},
	{version: "20261213_v39_san_ledger", apply: func(tx *gorm.DB) error {
		return tx.Exec(`CREATE TABLE ast_san_ledger (
            device_id uuid PRIMARY KEY REFERENCES ast_device(id),
            version bigint NOT NULL CHECK (version > 0),
            snapshot jsonb NOT NULL
        )`).Error
	}},
}

var legacyIndexes = []legacyIndex{
	{&domain.User{}, "idx_users_username"},
	{&domain.User{}, "idx_users_email"},
	{&domain.Role{}, "idx_roles_code"},
	{&domain.Permission{}, "idx_permissions_code"},
	{&domain.User{}, "uidx_users_username"},
	{&domain.User{}, "uidx_users_email"},
}

func models() []any {
	return []any{
		&domain.Department{},
		&domain.User{},
		&domain.Role{},
		&domain.Permission{},
		&domain.LDAPConfig{},
		&domain.LDAPSyncLog{},
		&domain.LDAPSyncPlanSnapshot{},
		&domain.OrganizationState{},
		&domain.AuthorizationState{},
		&domain.AuthorizationOutbox{},
	}
}

// Migrate applies each registered migration once. Each version row is written
// in the same transaction as its schema/data changes, so a failed migration is
// retried on the next startup instead of being reported as complete.
func Migrate(db *gorm.DB) error {
	if err := db.AutoMigrate(&domain.SchemaMigration{}); err != nil {
		return fmt.Errorf("initialize migration ledger: %w", err)
	}
	for _, current := range migrations {
		if err := applyMigration(db, current); err != nil {
			return fmt.Errorf("apply database migration %s: %w", current.version, err)
		}
	}
	return nil
}

func applyMigration(db *gorm.DB, current migration) error {
	return db.Transaction(func(tx *gorm.DB) error {
		ledgerEntry := domain.SchemaMigration{Version: current.version}
		result := tx.Clauses(clause.OnConflict{
			Columns:   []clause.Column{{Name: "version"}},
			DoNothing: true,
		}).Create(&ledgerEntry)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected == 0 {
			return nil
		}
		return current.apply(tx)
	})
}

func migrateSecurityRevisionState(tx *gorm.DB) error {
	migrator := tx.Migrator()
	for _, idx := range legacyIndexes {
		if migrator.HasTable(idx.model) && migrator.HasIndex(idx.model, idx.name) {
			if err := migrator.DropIndex(idx.model, idx.name); err != nil {
				return fmt.Errorf("drop legacy index %s: %w", idx.name, err)
			}
		}
	}
	if err := tx.AutoMigrate(models()...); err != nil {
		return fmt.Errorf("auto migrate application schema: %w", err)
	}
	if err := tx.Model(&domain.User{}).
		Where("auth_version < 1 OR auth_version IS NULL").
		Update("auth_version", 1).Error; err != nil {
		return fmt.Errorf("backfill user auth versions: %w", err)
	}
	if err := ensureRevisionRow(tx, "organization_state", "018f2a51-55b2-7f19-9000-000000000001"); err != nil {
		return fmt.Errorf("initialize organization revision: %w", err)
	}
	if err := ensureRevisionRow(tx, "authorization_state", "018f2a51-55b2-7f19-9000-000000000002"); err != nil {
		return fmt.Errorf("initialize authorization revision: %w", err)
	}
	return nil
}

func migrateLDAPSyncRequestID(tx *gorm.DB) error {
	if err := tx.AutoMigrate(&domain.LDAPSyncLog{}); err != nil {
		return fmt.Errorf("add LDAP sync request correlation: %w", err)
	}
	return nil
}

func migrateAuthorizationOutboxRetry(tx *gorm.DB) error {
	if err := tx.AutoMigrate(&domain.AuthorizationOutbox{}); err != nil {
		return fmt.Errorf("add authorization outbox retry state: %w", err)
	}
	return tx.Model(&domain.AuthorizationOutbox{}).
		Where("next_attempt_at IS NULL").
		Update("next_attempt_at", tx.NowFunc()).Error
}

func migrateLDAPRecoverableTasks(tx *gorm.DB) error {
	if err := tx.AutoMigrate(&domain.LDAPConfig{}, &domain.LDAPSyncLog{}, &domain.LDAPSyncPlanSnapshot{}); err != nil {
		return fmt.Errorf("add LDAP plan and recoverable task state: %w", err)
	}
	return nil
}

func ensureRevisionRow(tx *gorm.DB, table, idText string) error {
	// Table names are fixed constants at call sites; the value remains parameterized.
	id := uuid.MustParse(idText)
	switch table {
	case "organization_state":
		row := domain.OrganizationState{ID: id, Revision: 1}
		return tx.Where("id = ?", id).Attrs(row).FirstOrCreate(&domain.OrganizationState{}).Error
	case "authorization_state":
		row := domain.AuthorizationState{ID: id, Revision: 1}
		return tx.Where("id = ?", id).Attrs(row).FirstOrCreate(&domain.AuthorizationState{}).Error
	default:
		return fmt.Errorf("unsupported revision state table %q", table)
	}
}
