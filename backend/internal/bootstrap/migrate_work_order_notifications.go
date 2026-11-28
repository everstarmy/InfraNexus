package bootstrap

import (
	_ "embed"

	"gorm.io/gorm"
)

//go:embed work_order_notifications_schema.sql
var workOrderNotificationsSchema string

func migrateWorkOrderNotifications(tx *gorm.DB) error {
	return tx.Exec(workOrderNotificationsSchema).Error
}
