package bootstrap

import (
	_ "embed"

	"gorm.io/gorm"
)

//go:embed stocktake_schema.sql
var stocktakeSchema string

//go:embed disk_stock_policy.sql
var diskStockPolicySchema string

func migrateDiskStockPolicies(tx *gorm.DB) error { return tx.Exec(diskStockPolicySchema).Error }

func migrateStocktakes(tx *gorm.DB) error { return tx.Exec(stocktakeSchema).Error }
