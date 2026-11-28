package bootstrap

import (
	_ "embed"

	"gorm.io/gorm"
)

//go:embed work_order_workflows_schema.sql
var workOrderWorkflowsSchema string

func migrateWorkOrderWorkflows(tx *gorm.DB) error {
	return tx.Exec(workOrderWorkflowsSchema).Error
}
