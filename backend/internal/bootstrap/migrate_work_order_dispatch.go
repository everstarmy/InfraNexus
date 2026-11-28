package bootstrap

import (
	_ "embed"

	"gorm.io/gorm"
)

//go:embed work_order_dispatch_schema.sql
var workOrderDispatchSchema string

func migrateWorkOrderDispatch(tx *gorm.DB) error {
	return tx.Exec(workOrderDispatchSchema).Error
}
