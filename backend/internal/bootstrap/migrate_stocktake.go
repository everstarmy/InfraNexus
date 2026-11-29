package bootstrap

import (
	_ "embed"

	"gorm.io/gorm"
)

//go:embed stocktake_schema.sql
var stocktakeSchema string

func migrateStocktakes(tx *gorm.DB) error { return tx.Exec(stocktakeSchema).Error }
