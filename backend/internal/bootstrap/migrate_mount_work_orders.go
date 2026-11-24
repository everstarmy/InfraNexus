package bootstrap

import (
	_ "embed"

	"gorm.io/gorm"
)

//go:embed mount_work_order_schema.sql
var mountWorkOrderSchema string

func migrateMountWorkOrders(tx *gorm.DB) error {
	return tx.Exec(mountWorkOrderSchema).Error
}
