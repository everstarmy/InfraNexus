package bootstrap

import (
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	"infranexus/internal/domain"
	"infranexus/internal/repository"
	"infranexus/internal/service"
)

// Exercise the real storage path at a fixed cardinality, independent of capture
// files. Adapter and ingestion semantics are covered by the HTTPS fixtures.
func TestMixedMetricCapacity(t *testing.T) {
	if os.Getenv("INFRANEXUS_REQUIRE_TIMESCALE") != "1" {
		t.Skip("dedicated TimescaleDB required")
	}
	app, _, _ := setupTestApp(t)
	db, ctx := app.DB, t.Context()
	if err := migrateMetricSources(db); err != nil {
		t.Fatal(err)
	}
	repo := repository.NewMetricRepository(db)
	base := time.Date(2025, 1, 1, 0, 0, 0, 0, time.UTC)
	exec := func(q string, args ...any) {
		t.Helper()
		if err := db.Exec(q, args...).Error; err != nil {
			t.Fatal(err)
		}
	}
	scalar := func(q string) int64 {
		t.Helper()
		var n int64
		if err := db.Raw(q).Scan(&n).Error; err != nil {
			t.Fatal(err)
		}
		return n
	}
	exec(`INSERT INTO mon_fos_metric(id,device_id,task_id,observed_at,subject,rx_mbps,crc_errors)
 SELECT gen_random_uuid(),?,gen_random_uuid(),?::timestamptz+i*interval '1 minute',p::text,(i+p)%101,i/120
 FROM generate_series(0,1439) i CROSS JOIN generate_series(1,64) p`, uuid.New(), base)
	for _, g := range []struct {
		key              string
		subjects, offset int
	}{{"fan_speed", 24, 6000}, {"pool_free_bytes", 8, 1000000000}} {
		exec(`INSERT INTO mon_gauge_metric(id,device_id,task_id,observed_at,subject,metric_key,reading,period_seconds)
 SELECT gen_random_uuid(),?,gen_random_uuid(),?::timestamptz+i*interval '1 minute',p::text,?,?::bigint+(i+p)%101,60
 FROM generate_series(0,1439) i CROSS JOIN generate_series(1,?) p`, uuid.New(), base, g.key, g.offset, g.subjects)
	}
	exec("INSERT INTO mon_metric_pending(bucket) SELECT ?::timestamptz+i*interval '5 minutes' FROM generate_series(0,287) i", base)
	cut := map[string]time.Time{"raw": base.AddDate(0, 0, 1), "5m": base.AddDate(0, 0, -30), "1h": base.AddDate(0, 0, -365), "1d": base.AddDate(-5, 0, 0)}
	retain := func() {
		t.Helper()
		if err := repo.Retain(ctx, cut, base.AddDate(0, 0, 2)); err != nil {
			t.Fatal(err)
		}
	}
	if repo.Retain(ctx, cut, base.AddDate(0, 0, 2)) == nil {
		t.Fatal("retired unrefreshed samples")
	}
	if err := repo.Refresh(ctx); err != nil {
		t.Fatal(err)
	}
	if scalar("SELECT count(*) FROM mon_metric_pending") != 0 {
		t.Fatal("pending buckets")
	}
	// Fail the last ALTER on a populated v68 database. Neither earlier
	// compression settings nor the ledger entry may survive rollback.
	exec("ALTER MATERIALIZED VIEW mon_gauge_1d RENAME TO blocked_day")
	if MigrateMetrics(db) == nil || scalar("SELECT count(*) FROM schema_migrations WHERE version='20261222_v74_metric_compression'") != 0 || scalar("SELECT count(*) FROM timescaledb_information.continuous_aggregates WHERE view_schema=current_schema() AND compression_enabled") != 0 {
		t.Fatal("partial compression migration")
	}
	exec("ALTER MATERIALIZED VIEW blocked_day RENAME TO mon_gauge_1d")
	for range 2 {
		if err := MigrateMetrics(db); err != nil {
			t.Fatal(err)
		}
	}
	const rawSize = `SELECT public.hypertable_size('mon_fos_metric')+public.hypertable_size('mon_gauge_metric')`
	const rollupSize = `SELECT sum(public.hypertable_size(format('%I.%I',materialization_hypertable_schema,materialization_hypertable_name)::regclass))::bigint FROM timescaledb_information.continuous_aggregates WHERE view_schema=current_schema() AND view_name LIKE 'mon_%'`
	svc, err := service.NewMetricService(repo, domain.MetricRetention{}, app.Logger)
	if err != nil {
		t.Fatal(err)
	}
	check := func(hour int) *domain.MetricStorage {
		t.Helper()
		at := base.Add(time.Duration(hour) * time.Hour)
		for range 2 {
			if err := repo.SampleStorage(ctx, at); err != nil {
				t.Fatal(err)
			}
		}
		if err := repo.RecordMaintenance(ctx, domain.MetricMaintenance{CheckedAt: &at, MaintenanceAt: &at}); err != nil {
			t.Fatal(err)
		}
		st := svc.Storage(ctx, at)
		if st.Unavailable || len(st.Tiers) != 4 || st.CheckedAt == nil || !st.CheckedAt.Equal(at) || st.Pending != 0 {
			t.Fatal("storage snapshot", st)
		}
		return st
	}
	before, summary := scalar(rawSize), scalar(rollupSize)
	if m := check(0); m.Bytes != before+summary || m.Tiers[0].Compressed != 0 {
		t.Fatal("before compression", m)
	}
	cut["raw"] = base
	retain()
	after := scalar(rawSize)
	if m := check(1); m.Bytes != after+summary || m.Tiers[0].Compressed != 2 || m.Tiers[0].BeforeBytes <= m.Tiers[0].AfterBytes {
		t.Fatal("compressed raw", m)
	}
	if scalar(rollupSize) != summary {
		t.Fatal("compressed mutable rollups")
	}
	if after <= 0 || after >= before {
		t.Fatal("raw compression", before, after)
	}
	cut["raw"] = base.AddDate(0, 0, 32)
	retain()
	if m := check(2); m.Tiers[0].RemovedChunks != 2 {
		t.Fatal("removed chunk count", m)
	}
	retain()
	compressed := scalar(rollupSize)
	m := check(3)
	if m.CleanedAt == nil || m.Tiers[0].RemovedChunks != 0 || m.Tiers[0].Chunks != 0 || m.Tiers[1].Compressed != 2 || m.Tiers[3].Compressed != 2 {
		t.Fatal("after cleanup", m)
	}
	if compressed <= 0 || compressed >= summary {
		t.Fatal("rollup compression", summary, compressed)
	}
	t.Logf("138240 samples, raw bytes %d -> %d, aggregate bytes %d -> %d", before, after, summary, compressed)
	if scalar("SELECT (SELECT count(*) FROM mon_fos_metric)+(SELECT count(*) FROM mon_gauge_metric)") != 0 {
		t.Fatal("expired raw data")
	}
	if scalar(`SELECT count(DISTINCT a.view_name) FROM timescaledb_information.continuous_aggregates a JOIN timescaledb_information.chunks c ON (c.hypertable_schema,c.hypertable_name)=(a.materialization_hypertable_schema,a.materialization_hypertable_name) WHERE a.view_schema=current_schema() AND c.is_compressed`) != 6 {
		t.Fatal("missing compressed aggregates")
	}
	for _, tier := range []string{"5m", "1h", "1d"} {
		for _, group := range []struct {
			prefix, field string
			series        int64
		}{{"mon_fos_", "rx_mbps", 64}, {"mon_gauge_", "reading", 32}} {
			if scalar("SELECT sum("+group.field+"_n)::bigint FROM "+group.prefix+tier) != group.series*1440 {
				t.Fatal("incomplete aggregate", tier, group.prefix)
			}
		}
	}
}

func TestMetricStorageOverview(t *testing.T) {
	if os.Getenv("INFRANEXUS_REQUIRE_TIMESCALE") != "1" {
		t.Skip("dedicated TimescaleDB required")
	}
	t.Setenv("INFRANEXUS_TEST_METRIC_API", "1")
	app, web, _ := setupTestApp(t)
	token := adminToken(t, web)
	read := func() *domain.MetricStorage {
		return receivingOK[domain.CollectionOverview](t, web, "GET", "/collection/overview", token, nil).MetricStorage
	}
	if m := read(); m == nil || !m.Unavailable {
		t.Fatal("missing storage must not break the overview", m)
	}
	if err := MigrateMetrics(app.DB); err != nil {
		t.Fatal(err)
	}
	repo := repository.NewMetricRepository(app.DB)
	now := time.Now().UTC().Add(-time.Minute)
	ctx := t.Context()
	if err := repo.SampleStorage(ctx, now); err != nil {
		t.Fatal(err)
	}
	if err := app.DB.Exec("INSERT INTO mon_metric_pending(bucket) VALUES (?)", now.Truncate(5*time.Minute)).Error; err != nil {
		t.Fatal(err)
	}
	if err := repo.RecordMaintenance(ctx, domain.MetricMaintenance{CheckedAt: &now, MaintenanceAt: &now, MaintenanceFailed: true}); err != nil {
		t.Fatal(err)
	}
	at := now.Add(time.Second)
	if err := repo.RecordMaintenance(ctx, domain.MetricMaintenance{CheckedAt: &at, RefreshFailed: true}); err != nil {
		t.Fatal(err)
	}
	m := read()
	if m == nil || m.Unavailable || !m.RefreshFailed || !m.MaintenanceFailed || m.Oldest == nil || m.Pending != 1 || len(m.Tiers) != 4 || m.ForecastBytes != nil {
		t.Fatal("missing maintenance data", m)
	}
	if err := repo.Refresh(ctx); err != nil {
		t.Fatal(err)
	}
	at = at.Add(time.Second)
	if err := repo.RecordMaintenance(ctx, domain.MetricMaintenance{CheckedAt: &at, MaintenanceAt: &at}); err != nil {
		t.Fatal(err)
	}
	if m = read(); m == nil || m.Unavailable || m.RefreshFailed || m.MaintenanceFailed || m.Pending != 0 || m.Oldest != nil {
		t.Fatal("stale maintenance failure", m)
	}
}
