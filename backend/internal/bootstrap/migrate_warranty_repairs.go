package bootstrap

import (
	_ "embed"

	"gorm.io/gorm"
)

//go:embed warranty_repair_schema.sql
var warrantyRepairSchema string

func migrateWarrantyRepairs(tx *gorm.DB) error { return tx.Exec(warrantyRepairSchema).Error }

//go:embed repair_tracking.sql
var repairTrackingSchema string

func migrateRepairTracking(tx *gorm.DB) error { return tx.Exec(repairTrackingSchema).Error }

//go:embed repair_handling.sql
var repairHandlingSchema string

func migrateRepairHandling(tx *gorm.DB) error { return tx.Exec(repairHandlingSchema).Error }

//go:embed device_contracts.sql
var deviceContractsSchema string

//go:embed bulk_device_contracts.sql
var bulkDeviceContractsSchema string

//go:embed warranty_renewal.sql
var warrantyRenewalSchema string

//go:embed renewal_progress.sql
var renewalProgressSchema string
