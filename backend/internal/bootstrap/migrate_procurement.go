package bootstrap

import (
	_ "embed"
	"gorm.io/gorm"
)

//go:embed procurement_schema.sql
var procurementSchema string

func migrateProcurement(tx *gorm.DB) error { return tx.Exec(procurementSchema).Error }
