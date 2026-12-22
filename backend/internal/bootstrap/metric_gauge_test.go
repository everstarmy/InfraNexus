package bootstrap

import (
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	"infranexus/internal/domain"
	"infranexus/internal/repository"
)

func TestGaugeHistory(t *testing.T) {
	if os.Getenv("INFRANEXUS_REQUIRE_TIMESCALE") != "1" {
		t.Skip("dedicated TimescaleDB required")
	}
	f, d := equipmentPollFixture(t, "memory")
	db, ctx := f.container.DB, t.Context()
	if err := db.Exec("CREATE TABLE mon_gauge_1h(blocker int)").Error; err != nil {
		t.Fatal(err)
	}
	if MigrateMetrics(db) == nil || db.Migrator().HasTable("mon_gauge_metric") {
		t.Fatal("partial migration")
	}
	if err := db.Exec("DROP TABLE mon_gauge_1h").Error; err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := MigrateMetrics(db); err != nil {
			t.Fatal(err)
		}
	}
	repo := repository.NewMetricRepository(db)
	polls := repository.NewMetricPollRepository(db)
	now := time.Now().UTC().Truncate(24 * time.Hour)
	base := now.AddDate(0, 0, -10)
	write := func(minutes int, value float64) {
		at := base.Add(time.Duration(minutes) * time.Minute)
		started := time.Now()
		task := domain.PollRecord{ID: uuid.New(), DeviceID: d.DeviceID, EndpointID: d.EndpointID, Version: d.Version, PeriodSeconds: 60, Capability: domain.Performance, QueuedAt: started, StartedAt: &started, Deadline: started.Add(time.Minute)}
		if err := polls.Start(ctx, task); err != nil {
			t.Fatal(err)
		}
		readings := []domain.ObservedMetricReading{{Key: "temperature", Subject: "1", Value: value}, {Key: "fan_speed", Subject: "1", Value: 7000}}
		task.State = "succeeded"
		if err := polls.End(ctx, task, domain.PollResult{ObservedAt: at, Observation: &domain.EquipmentObservation{ObservedAt: at, Metrics: &readings, Source: "h3c.redfish", Health: "unknown"}}); err != nil {
			t.Fatal(err)
		}
	}
	read := func(tier, key string) []domain.MetricBucket {
		rows, err := repo.Read(ctx, domain.MetricQuery{DeviceID: d.DeviceID, From: base, To: now, Key: key, Tier: tier, Subject: "1"})
		if err != nil {
			t.Fatal(err)
		}
		return rows
	}
	refresh := func() {
		if err := repo.Refresh(ctx); err != nil {
			t.Fatal(err)
		}
	}
	write(3, 0)
	write(5, 30)
	refresh()
	if rows := read("5m", "temperature"); len(rows) != 2 || !rows[1].Gap {
		t.Fatal("missing discontinuity")
	}
	write(4, 15)
	write(4, 99)
	refresh()
	for _, tier := range []string{"raw", "5m", "1h", "1d"} {
		rows := read(tier, "temperature")
		if len(rows) == 0 || rows[len(rows)-1].Gap {
			t.Fatal("late repair", tier)
		}
		if tier == "raw" && (len(rows) != 3 || *rows[1].Value != 15) {
			t.Fatal("duplicate changed history")
		}
		if tier == "1h" || tier == "1d" {
			if len(rows) != 1 || rows[0].Count != 3 || *rows[0].Value != 15 || *rows[0].Low != 0 || *rows[0].High != 30 || *rows[0].FirstValue != 0 || *rows[0].LastValue != 30 {
				t.Fatal("incorrect aggregate", tier)
			}
		}
		if fan := read(tier, "fan_speed"); len(fan) != len(rows) || *fan[0].Value != 7000 {
			t.Fatal("series crossed")
		}
	}
	limits := map[string]time.Time{"raw": now.AddDate(0, 0, -30), "5m": now.AddDate(0, 0, -90), "1h": now.AddDate(-1, 0, 0), "1d": now.AddDate(-5, 0, 0)}
	if err := repo.Retain(ctx, limits, now.AddDate(0, 0, -7)); err != nil {
		t.Fatal(err)
	}
	var compressed int
	if err := db.Raw("SELECT count(*) FROM timescaledb_information.chunks WHERE hypertable_schema=current_schema() AND hypertable_name='mon_gauge_metric' AND is_compressed").Scan(&compressed).Error; err != nil || compressed < 1 {
		t.Fatal("gauge compression", err)
	}
	write(6, 35)
	refresh()
	if rows := read("1h", "temperature"); len(rows) != 1 || rows[0].Count != 4 {
		t.Fatal("compressed backfill")
	}
	verifyMetricBackup(t, db, "mon_gauge_")
	limits["raw"] = base.AddDate(0, 0, 1)
	if err := repo.Retain(ctx, limits, base); err != nil {
		t.Fatal(err)
	}
	if len(read("raw", "temperature")) != 0 || len(read("5m", "temperature")) != 2 {
		t.Fatal("retention")
	}
}
