package bootstrap

import (
	_ "embed"

	"gorm.io/gorm"
)

//go:embed device_work_order_schema.sql
var deviceWorkOrderSchema string

func migrateDeviceWorkOrders(tx *gorm.DB) error { return tx.Exec(deviceWorkOrderSchema).Error }
