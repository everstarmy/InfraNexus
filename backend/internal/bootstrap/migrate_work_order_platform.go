package bootstrap

import (
	_ "embed"

	"gorm.io/gorm"
)

//go:embed work_order_platform_schema.sql
var workOrderPlatformSchema string

func migrateWorkOrderPlatform(tx *gorm.DB) error {
	return tx.Exec(workOrderPlatformSchema).Error
}
