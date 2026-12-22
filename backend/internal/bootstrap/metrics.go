package bootstrap

import (
	_ "embed"
	"errors"

	"gorm.io/gorm"
)

//go:embed metric_storage.sql
var metricStorageSQL string

//go:embed metric_fos.sql
var metricFOSSQL string

//go:embed metric_gauge.sql
var metricGaugeSQL string

//go:embed passive_timescale.sql
var passiveTimescaleSQL string

// MigrateMetrics is separate from base migrations. Installing the extension
// requires a DBA and is never attempted by a normal application startup.
func MigrateMetrics(db *gorm.DB) error {
	if err := migrateMetricSources(db); err != nil {
		return err
	}
	if err := applyMigration(db, migration{version: "20261222_v74_metric_compression", apply: compressRollups}); err != nil {
		return err
	}
	if err := applyMigration(db, migration{version: "20261222_v75_metric_storage", apply: func(tx *gorm.DB) error { return tx.Exec(metricStorageSQL).Error }}); err != nil {
		return err
	}
	return applyMigration(db, migration{version: "20261223_v76_metric_failure_stage", apply: func(tx *gorm.DB) error {
		return tx.Exec("ALTER TABLE mon_metric_maintenance ADD COLUMN failure_stage text NOT NULL DEFAULT '' CHECK(failure_stage IN ('','cleanup','compression','deferred'))").Error
	}})
}

func migrateMetricSources(db *gorm.DB) error {
	var installed bool
	if err := db.Raw(`SELECT EXISTS(SELECT 1 FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace WHERE e.extname='timescaledb' AND n.nspname='public')`).Scan(&installed).Error; err != nil {
		return err
	}
	if !installed {
		return errors.New("collection.timescale requires TimescaleDB in public")
	}
	if err := applyMigration(db, migration{version: "20261218_v54_fos_metrics", apply: func(tx *gorm.DB) error { return tx.Exec(metricFOSSQL).Error }}); err != nil {
		return err
	}
	if err := applyMigration(db, migration{version: "20261218_v55_metric_rollups", apply: metricRollups}); err != nil {
		return err
	}
	if err := applyMigration(db, migration{version: "20261218_v59_passive_timescale", apply: func(tx *gorm.DB) error { return tx.Exec(passiveTimescaleSQL).Error }}); err != nil {
		return err
	}
	return applyMigration(db, migration{version: "20261222_v68_gauge_metrics", apply: func(tx *gorm.DB) error {
		if err := tx.Exec(metricGaugeSQL).Error; err != nil {
			return err
		}
		return createRollups(tx, true)
	}})
}

// Group small series within a device so sparse daily data can share batches.
func compressRollups(tx *gorm.DB) error {
	for _, prefix := range []string{"mon_fos_", "mon_gauge_"} {
		order := "subject,bucket DESC"
		if prefix == "mon_gauge_" {
			order = "metric_key,subject,bucket DESC"
		}
		for _, tier := range []string{"5m", "1h", "1d"} {
			if err := tx.Exec("ALTER MATERIALIZED VIEW " + prefix + tier + " SET (timescaledb.compress=true,timescaledb.compress_segmentby='device_id',timescaledb.compress_orderby='" + order + "')").Error; err != nil {
				return err
			}
		}
	}
	return nil
}
