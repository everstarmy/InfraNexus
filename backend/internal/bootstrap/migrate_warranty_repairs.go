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
