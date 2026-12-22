package bootstrap

import (
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	"infranexus/internal/domain"
	"infranexus/internal/repository"
)

func TestFOSMetricMigration(t *testing.T) {
	f, d := pollFixture(t)
	ctx := t.Context()
	db := f.container.DB
	var installed bool
	if err := db.Raw("SELECT EXISTS(SELECT 1 FROM pg_extension WHERE extname='timescaledb')").Scan(&installed).Error; err != nil {
		t.Fatal(err)
	}
	if !installed {
		if os.Getenv("INFRANEXUS_REQUIRE_TIMESCALE") == "1" {
			t.Fatal("expected real extension")
		}
		if MigrateMetrics(db) == nil || db.Migrator().HasTable("mon_fos_metric") {
			t.Fatal("silent fallback without extension")
		}
		return
	}
	if err := db.Exec("CREATE TABLE mon_fos_metric(dummy integer)").Error; err != nil {
		t.Fatal(err)
	}
	if MigrateMetrics(db) == nil {
		t.Fatal("ignored migration conflict")
	}
	if err := db.Exec("DROP TABLE mon_fos_metric").Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec("CREATE TABLE mon_fos_1h(blocker integer)").Error; err != nil {
		t.Fatal(err)
	}
	if MigrateMetrics(db) == nil || db.Migrator().HasTable("mon_metric_pending") {
		t.Fatal("mon_metric_pending migration did not roll back")
	}
	if err := db.Exec("DROP TABLE mon_fos_1h").Error; err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := MigrateMetrics(db); err != nil {
			t.Fatal(err)
		}
	}
	var count int64
	if err := db.Raw("SELECT count(*) FROM timescaledb_information.hypertables WHERE hypertable_schema=current_schema() AND hypertable_name='mon_fos_metric'").Scan(&count).Error; err != nil || count != 1 {
		t.Fatal("no hypertable", err)
	}
	polls := repository.NewMetricPollRepository(db)
	repo := repository.NewMetricRepository(db)
	now := time.Now().UTC().Truncate(time.Second)
	write := func(at time.Time, readings []domain.ObservedMetricReading, fail bool) {
		started := time.Now().UTC()
		task := domain.PollRecord{ID: uuid.New(), DeviceID: d.DeviceID, EndpointID: d.EndpointID, Version: d.Version, Capability: domain.Performance, QueuedAt: started, StartedAt: &started, Deadline: started.Add(time.Minute)}
		if err := polls.Start(ctx, task); err != nil {
			t.Fatal(err)
		}
		task.State = "succeeded"
		result := domain.PollResult{ObservedAt: at, Observation: &domain.EquipmentObservation{ObservedAt: at, Source: "fixture", Health: "unknown", Metrics: &readings}}
		if fail {
			task.StartedAt = nil
		} // Force terminal compare-and-set failure after writing.
		err := polls.End(ctx, task, result)
		if (err != nil) != fail {
			t.Fatalf("unexpected transaction result %v", err)
		}
	}
	write(now, []domain.ObservedMetricReading{{Subject: "0/1", Key: "port_rx_rate", Value: 0}, {Subject: "0/1", Key: "port_crc_errors", Value: 2}, {Subject: "device", Key: "online_ports", Value: 14}}, false)
	write(now.Add(-time.Minute), []domain.ObservedMetricReading{{Subject: "0/1", Key: "fos_in_rate_raw", Value: 24}}, false)
	write(now, []domain.ObservedMetricReading{{Subject: "0/1", Key: "port_rx_rate", Value: 22}}, false)
	write(now.Add(-time.Second*30), []domain.ObservedMetricReading{{Subject: "0/1", Key: "port_rx_rate", Value: 100}}, true)
	rows, err := repo.FOSRange(ctx, d.DeviceID, "0/1", now.Add(-time.Hour), now.Add(time.Second))
	if err != nil || len(rows) != 2 || rows[0].RxRateRaw == nil || *rows[0].RxRateRaw != 24 || rows[0].RxMbps != nil || rows[1].RxMbps == nil || *rows[1].RxMbps != 0 || rows[1].CRCErrors == nil || *rows[1].CRCErrors != 2 {
		t.Fatal("late, duplicate, null or rolled-back reading incorrect", err, len(rows))
	}
	var latest time.Time
	if err = db.Raw("SELECT observed_at FROM mon_sample WHERE device_id=? AND capability='performance'", d.DeviceID).Scan(&latest).Error; err != nil || !latest.Equal(now) {
		t.Fatal("late arrival replaced latest", err)
	}
}

func TestMetricRollups(t *testing.T) {
	t.Setenv("INFRANEXUS_TEST_METRIC_API", "1")
	if os.Getenv("INFRANEXUS_REQUIRE_TIMESCALE") != "1" {
		t.Skip("dedicated TimescaleDB required")
	}
	f, d := pollFixture(t)
	db := f.container.DB
	ctx := t.Context()
	if err := MigrateMetrics(db); err != nil {
		t.Fatal(err)
	}
	repo := repository.NewMetricRepository(db)
	now := time.Now().UTC().Truncate(24 * time.Hour)
	base := now.AddDate(0, 0, -10)
	write := func(at time.Time, rate, crc float64) {
		v := []domain.ObservedMetricReading{{Key: "port_rx_rate", Subject: "0/1", Value: rate}, {Key: "port_crc_errors", Subject: "0/1", Value: crc}}
		if err := repo.WriteFOS(ctx, domain.PollRecord{ID: uuid.New(), DeviceID: d.DeviceID, Capability: domain.Performance}, domain.EquipmentObservation{ObservedAt: at, Metrics: &v}); err != nil {
			t.Fatal(err)
		}
	}
	read := func(tier, key string) []domain.MetricBucket {
		rows, err := repo.Read(ctx, domain.MetricQuery{Tier: tier, Key: key, DeviceID: d.DeviceID, Subject: "0/1", From: base, To: now})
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
	write(base, 0, 100)
	write(base.Add(2*time.Minute), 20, 109)
	write(base.Add(3*time.Minute), 30, 1)
	write(base.Add(6*time.Minute), 50, 2)
	refresh()
	write(base.Add(time.Minute), 10, 104)
	cutoffs := map[string]time.Time{"raw": now.AddDate(0, 0, -30), "5m": now.AddDate(0, 0, -90), "1h": now.AddDate(-1, 0, 0), "1d": now.AddDate(-5, 0, 0)}
	cutoffs["raw"] = base.AddDate(0, 0, 1)
	if repo.Retain(ctx, cutoffs, now.AddDate(0, 0, -7)) == nil {
		t.Fatal("retention crossed pending refresh")
	}
	cutoffs["raw"] = now.AddDate(0, 0, -30)
	if err := repo.Retain(ctx, cutoffs, base); err != nil {
		t.Fatal("active ingestion blocked safe retention", err)
	}
	refresh()
	raw := read("raw", "port_crc_delta")
	if len(raw) != 5 || raw[0].Value != nil || raw[1].Value == nil || *raw[1].Value != 4 || raw[2].Value == nil || *raw[2].Value != 5 || !raw[3].Reset || raw[3].Value != nil || !raw[4].Gap || raw[4].Value != nil {
		t.Fatalf("invalid counter continuity %+v", raw)
	}
	for _, tier := range []string{"1h", "1d"} {
		rows := read(tier, "port_rx_rate")
		if len(rows) != 1 || rows[0].Count != 5 || rows[0].Value == nil || *rows[0].Value != 22 || *rows[0].Low != 0 || *rows[0].High != 50 || !rows[0].HighAt.Equal(base.Add(6*time.Minute)) || *rows[0].FirstValue != 0 || *rows[0].LastValue != 50 {
			t.Fatalf("bad weighted rollup %s %+v", tier, rows)
		}
		delta := read(tier, "port_crc_delta")
		if len(delta) != 1 || delta[0].Value == nil || *delta[0].Value != 9 || !delta[0].Reset {
			t.Fatal("invalid increments", tier)
		}
	}
	if err := repo.Retain(ctx, cutoffs, now.AddDate(0, 0, -7)); err != nil {
		t.Fatal(err)
	}
	var compressed int
	if err := db.Raw("SELECT count(*) FROM timescaledb_information.chunks WHERE hypertable_schema=current_schema() AND hypertable_name='mon_fos_metric' AND is_compressed").Scan(&compressed).Error; err != nil || compressed < 1 {
		t.Fatal("no compression", err)
	}
	write(base.Add(4*time.Minute), 40, 2)
	refresh()
	if got := read("5m", "port_rx_rate"); len(got) != 2 || got[0].Count != 5 || got[0].Coverage != 1 {
		t.Fatal("post-compression refresh", got)
	}
	url := "/collection/metrics/" + d.DeviceID.String() + "?subject=0%2F1&key=port_rx_rate&from=" + base.Format(time.RFC3339) + "&to=" + now.Format(time.RFC3339)
	series := receivingOK[domain.MetricSeries](t, f.app, "GET", url, f.token, nil)
	if !series.Enabled || series.Tier != "1h" || len(series.Points) != 1 || series.Points[0].Count != 6 {
		t.Fatal("metric API", series)
	}
	if r := receivingRequest(t, f.app, "GET", url+"&tier=invalid", f.token, uuid.NewString(), nil); r.Status != 400 {
		t.Fatal("invalid tier accepted", r.Status)
	}
	if r := receivingRequest(t, f.app, "GET", url, "", uuid.NewString(), nil); r.Status != 401 {
		t.Fatal("not authenticated", r.Status)
	}
	verifyMetricBackup(t, db, "mon_fos_")
	cutoffs["raw"] = base.AddDate(0, 0, 1)
	if err := repo.Retain(ctx, cutoffs, base); err != nil {
		t.Fatal(err)
	}
	if len(read("raw", "port_rx_rate")) != 0 || len(read("5m", "port_rx_rate")) != 2 {
		t.Fatal("retention damaged aggregate")
	}

	for j, tier := range []string{"5m", "1h", "1d"} {
		for k, name := range []string{"raw", "5m", "1h", "1d"} {
			if k <= j+1 {
				cutoffs[name] = base.AddDate(0, 0, 2+j-k)
			}
		}
		if err := repo.Retain(ctx, cutoffs, base); err != nil {
			t.Fatal(err)
		}
		if len(read(tier, "port_rx_rate")) != 0 {
			t.Fatal("expired points visible", tier)
		}
		if j < 2 && len(read([]string{"1h", "1d"}[j], "port_rx_rate")) == 0 {
			t.Fatal("coarser points lost", tier)
		}
	}
}
