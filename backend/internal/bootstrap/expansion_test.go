package bootstrap

import (
	"github.com/google/uuid"
	"gorm.io/gorm"
	"infranexus/internal/config"
	"infranexus/internal/core/logger"
	"infranexus/internal/domain"
	"infranexus/internal/repository"
	"infranexus/internal/service/expansion"
	"infranexus/internal/testdb"
	"log/slog"
	"os"
	"slices"
	"testing"
	"time"
)

func TestExpansionMigration(t *testing.T) {
	db, err := gorm.Open(testdb.Dialector(t), &gorm.Config{Logger: logger.NewGORM(slog.Default(), config.SQLLogConfig{Level: "silent"}, "postgres")})
	if err != nil {
		t.Fatal(err)
	}
	migrateTestDatabaseThrough(t, db, "20261220_v65_panel_probe")
	if err = db.Exec("INSERT INTO mon_adapter(id,code,category,validation_level) VALUES(gen_random_uuid(),'h3c.redfish','server','replay')").Error; err != nil {
		t.Fatal(err)
	}
	if Migrate(db) == nil {
		t.Fatal("missing collision")
	}
	var n int64
	if err = db.Table("mon_adapter").Count(&n).Error; err != nil || n != 2 {
		t.Fatal("partial catalog")
	}
	if err = db.Exec("DELETE FROM mon_adapter WHERE code='h3c.redfish'").Error; err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err = Migrate(db); err != nil {
			t.Fatal(err)
		}
	}
	if err = db.Table("mon_adapter").Count(&n).Error; err != nil || n != 3 {
		t.Fatal("incomplete catalog")
	}
}

func TestExpansionPoll(t *testing.T) {
	for _, tc := range []struct{ adapter, env, kind string }{{expansion.Redfish, "R4900_CAPTURE_ROOT", "memory"}, {expansion.OceanStor, "DORADO_CAPTURE_ROOT", "controller"}} {
		t.Run(tc.adapter, func(t *testing.T) {
			dir := os.Getenv(tc.env)
			if dir == "" {
				t.Skip("external archive required")
			}
			root, err := os.OpenRoot(dir)
			if err != nil {
				t.Fatal("missing fixture")
			}
			defer root.Close()
			c, err := expansion.Open(t.Context(), root.FS(), tc.adapter)
			if err != nil {
				t.Fatal(err)
			}
			f, d := equipmentPollFixture(t, tc.kind, c.Serial)
			if d.Adapter != tc.adapter {
				t.Fatal("wrong adapter")
			}
			driver := expansion.NewReplayDriver(d.DeviceID, c)
			runPollDriver(t, f, driver)
			for _, cap := range []domain.Capability{domain.Configuration, domain.Health, domain.Performance, domain.Probe} {
				req := requestCapability(t, f, d, cap)
				result := waitPoll(t, f, req.ID)
				if result.State != "succeeded" && result.Reason != "older_observation" {
					t.Fatal(cap, result.State, result.Reason)
				}
			}
			path := "/assets/devices/" + d.DeviceID.String()
			detail := receivingOK[struct {
				Observation *domain.EquipmentObservation `json:"observation"`
			}](t, f.app, "GET", path, f.token, nil)
			obs := detail.Observation
			if obs == nil || obs.Source != tc.adapter || len(obs.SampleTimes) != 3 || obs.Metrics == nil || len(*obs.Metrics) != len(*c.Observation.Metrics) || obs.LogicalConfig == nil || len(*obs.LogicalConfig) != len(*c.Observation.LogicalConfig) {
				t.Fatal("missing data in device detail")
			}
			if tc.adapter == expansion.OceanStor && (obs.Alerts == nil || len(*obs.Alerts) != 0) {
				t.Fatal("missing active list")
			}
			if f.count(t, "mon_observed_config", "device_id", d.DeviceID) != 1 {
				t.Fatal("config history")
			}
			repo := repository.NewPollRepository(f.container.DB)
			write := func(n int, parts []domain.ObservedPart) {
				at := obs.ObservedAt.Add(time.Duration(n) * time.Second)
				now := time.Now().UTC()
				task := domain.PollRecord{ID: uuid.New(), DeviceID: d.DeviceID, EndpointID: d.EndpointID, Version: d.Version, Capability: domain.Health, QueuedAt: now, StartedAt: &now, Deadline: now.Add(time.Minute)}
				if e := repo.Start(t.Context(), task); e != nil {
					t.Fatal(e)
				}
				task.State = "succeeded"
				result := domain.PollResult{Hardware: &parts, ObservedAt: at, Observation: &domain.EquipmentObservation{Source: tc.adapter, Health: "unknown", ObservedAt: at}}
				if parts == nil {
					task.State = "failed"
					task.Reason = "network"
					result = domain.PollResult{Failure: domain.PollNetwork}
				}
				if e := repo.End(t.Context(), task, result); e != nil {
					t.Fatal(e)
				}
			}
			write(1, nil)
			write(2, c.Parts[:1])
			changed := slices.Clone(c.Parts)
			for i := range changed {
				if changed[i].Kind == "disk" {
					changed[i].Serial = "replacement"
					break
				}
			}
			write(4, changed)
			write(3, c.Parts)
			write(5, changed)
			h := receivingOK[domain.HardwareHistory](t, f.app, "GET", "/collection/hardware-history/"+d.DeviceID.String(), f.token, nil)
			if len(h.Observations) != 2 || len(h.Observations[0].Parts.Data()) != len(changed) || h.Observations[0].ReviewedAt != nil || h.Purchase == "" || h.AcceptedAt == nil {
				t.Fatal("replacement, outage or baseline history incorrect")
			}
		})
	}
}

func TestAutomaticAttemptMigration(t *testing.T) {
	db, err := gorm.Open(testdb.Dialector(t), &gorm.Config{Logger: logger.NewGORM(slog.Default(), config.SQLLogConfig{Level: "silent"}, "postgres")})
	if err != nil {
		t.Fatal(err)
	}
	migrateTestDatabaseThrough(t, db, "20261221_v66_expansion")
	if err = db.Exec("CREATE TABLE mon_automatic_attempts(blocker integer)").Error; err != nil {
		t.Fatal(err)
	}
	if Migrate(db) == nil {
		t.Fatal("index conflict not detected")
	}
	if err = db.Exec("DROP TABLE mon_automatic_attempts").Error; err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err = Migrate(db); err != nil {
			t.Fatal(err)
		}
	}
	if !db.Migrator().HasIndex("mon_poll_task", "mon_automatic_attempts") {
		t.Fatal("missing attempt index")
	}
}
func TestCollectionOverviewMigration(t *testing.T) {
	db, err := gorm.Open(testdb.Dialector(t), &gorm.Config{Logger: logger.NewGORM(slog.Default(), config.SQLLogConfig{Level: "silent"}, "postgres")})
	if err != nil {
		t.Fatal(err)
	}
	migrateTestDatabaseThrough(t, db, "20261222_v67_automatic_attempts")
	if err = db.Exec("CREATE TABLE mon_task_finished(blocker integer)").Error; err != nil {
		t.Fatal(err)
	}
	if Migrate(db) == nil {
		t.Fatal("index conflict not detected")
	}
	if err = db.Exec("DROP TABLE mon_task_finished").Error; err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err = Migrate(db); err != nil {
			t.Fatal(err)
		}
	}
	if !db.Migrator().HasIndex("mon_poll_task", "mon_task_finished") {
		t.Fatal("missing overview index")
	}
}

func TestRuntimeMigration(t *testing.T) {
	db, err := gorm.Open(testdb.Dialector(t), &gorm.Config{Logger: logger.NewGORM(slog.Default(), config.SQLLogConfig{Level: "silent"}, "postgres")})
	if err != nil {
		t.Fatal(err)
	}
	migrateTestDatabaseThrough(t, db, "20261222_v69_collection_overview")
	if err = db.Exec("CREATE TABLE mon_runtime_recent(blocker integer)").Error; err != nil {
		t.Fatal(err)
	}
	if Migrate(db) == nil || db.Migrator().HasColumn("mon_poll_task", "duration_ms") || db.Migrator().HasTable("mon_runtime_sample") {
		t.Fatal("index conflict not detected")
	}
	if err = db.Exec("DROP TABLE mon_runtime_recent").Error; err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err = Migrate(db); err != nil {
			t.Fatal(err)
		}
	}
	if !db.Migrator().HasIndex("mon_runtime_sample", "mon_runtime_recent") {
		t.Fatal("missing runtime index")
	}
}

func TestPlatformMigration(t *testing.T) {
	db, err := gorm.Open(testdb.Dialector(t), &gorm.Config{Logger: logger.NewGORM(slog.Default(), config.SQLLogConfig{Level: "silent"}, "postgres")})
	if err != nil {
		t.Fatal(err)
	}
	migrateTestDatabaseThrough(t, db, "20261222_v70_runtime_metrics")
	if err = db.Exec("CREATE TABLE mon_platform_active(blocker integer)").Error; err != nil {
		t.Fatal(err)
	}
	if Migrate(db) == nil || db.Migrator().HasColumn("mon_incident", "node_id") || db.Migrator().HasTable("mon_platform_check") {
		t.Fatal("index conflict not detected")
	}
	if err = db.Exec("DROP TABLE mon_platform_active").Error; err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err = Migrate(db); err != nil {
			t.Fatal(err)
		}
	}
	if !db.Migrator().HasIndex("mon_incident", "mon_platform_active") {
		t.Fatal("missing platform index")
	}
}

func TestAlertPolicyMigration(t *testing.T) {
	db, err := gorm.Open(testdb.Dialector(t), &gorm.Config{Logger: logger.NewGORM(slog.Default(), config.SQLLogConfig{Level: "silent"}, "postgres")})
	if err != nil {
		t.Fatal(err)
	}
	migrateTestDatabaseThrough(t, db, "20261222_v71_platform_alerts")
	if err = db.Exec("CREATE TABLE mon_reminder_latest(blocker integer)").Error; err != nil {
		t.Fatal(err)
	}
	if Migrate(db) == nil || db.Migrator().HasColumn("mon_platform_check", "reminders") || db.Migrator().HasTable("mon_alert_policy") {
		t.Fatal("index conflict not detected")
	}
	if err = db.Exec("DROP TABLE mon_reminder_latest").Error; err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err = Migrate(db); err != nil {
			t.Fatal(err)
		}
	}
	if !db.Migrator().HasIndex("mon_incident_outbox", "mon_reminder_latest") {
		t.Fatal("missing platform index")
	}
}

func TestTaskArchiveMigration(t *testing.T) {
	db, err := gorm.Open(testdb.Dialector(t), &gorm.Config{Logger: logger.NewGORM(slog.Default(), config.SQLLogConfig{Level: "silent"}, "postgres")})
	if err != nil {
		t.Fatal(err)
	}
	migrateTestDatabaseThrough(t, db, "20261222_v72_alert_policy")
	if err = db.Exec("CREATE TABLE mon_archive_due(blocker integer)").Error; err != nil {
		t.Fatal(err)
	}
	if Migrate(db) == nil || db.Migrator().HasColumn("mon_poll_task", "archive_retry") || db.Migrator().HasTable("mon_task_archive") {
		t.Fatal("index conflict not detected")
	}
	if err = db.Exec("DROP TABLE mon_archive_due").Error; err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err = Migrate(db); err != nil {
			t.Fatal(err)
		}
	}
	if !db.Migrator().HasIndex("mon_poll_task", "mon_archive_due") {
		t.Fatal("missing platform index")
	}
}
