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

func TestMetricAlertLifecycle(t *testing.T) {
	if os.Getenv("INFRANEXUS_REQUIRE_TIMESCALE") != "1" {
		t.Skip("dedicated TimescaleDB required")
	}
	t.Setenv("INFRANEXUS_TEST_METRIC_API", "1")
	app, web, _ := setupTestApp(t)
	db, ctx := app.DB, t.Context()
	if err := MigrateMetrics(db); err != nil {
		t.Fatal(err)
	}
	token := adminToken(t, web)
	const path = "/collection/alert-policy"
	p := receivingOK[domain.PolicyPage](t, web, "GET", path, token, nil).AlertPolicy
	if p.Config.Storage != domain.DefaultStorageRules() {
		t.Fatal("storage defaults")
	}
	p.Config.Storage.ClearPct = 90
	if res := receivingRequest(t, web, "PUT", path, token, uuid.NewString(), p); res.Status != 400 {
		t.Fatal("invalid thresholds accepted")
	}
	p.Config.Storage.ClearPct = 85
	p.Config.Storage.BacklogMin = 1
	p.Config.Storage.BudgetMiB = 1024
	p.Config.Global.Repeat = 1
	p.Config.Global.Escalate = 2
	now := time.Now().UTC().Truncate(time.Second)
	p.Config.Windows = []domain.AlertWindow{{Name: "中心维护", Start: now.Add(-time.Hour), End: now.Add(time.Hour)}}
	publish := func() { p.Revision = receivingOK[int64](t, web, "PUT", path, token, p) }
	publish()
	repo := repository.NewMetricRepository(db)
	svc, err := service.NewMetricService(repo, domain.MetricRetention{}, app.Logger)
	if err != nil {
		t.Fatal(err)
	}
	monitor := service.NewPlatformMonitor(repository.NewCollectionOverviewRepository(db), repository.NewPlatformRepository(db), true, nil, app.Logger, svc, app.Config)
	if err := repo.SampleStorage(ctx, now); err != nil {
		t.Fatal(err)
	}
	write := func(stage string) {
		t.Helper()
		if err := repo.RecordMaintenance(ctx, domain.MetricMaintenance{CheckedAt: &now, MaintenanceAt: &now, MaintenanceFailed: stage != "", FailureStage: stage}); err != nil {
			t.Fatal(err)
		}
	}
	tick := func(n int) {
		t.Helper()
		for range n {
			now = now.Add(15 * time.Second)
			if err := monitor.Evaluate(ctx, now); err != nil {
				t.Fatal(err)
			}
		}
	}
	list := func() []domain.Incident {
		return receivingOK[domain.IncidentPage](t, web, "GET", incidentPath+"?scope=platform", token, nil).Items
	}
	inbox := repository.NewIncidentRepository(db)
	deliver := func(want string) {
		t.Helper()
		if err := db.Exec("UPDATE mon_incident_delivery SET next_at=now() WHERE state='pending'").Error; err != nil {
			t.Fatal(err)
		}
		items, err := inbox.Deliver(ctx)
		if err != nil || want == "" && len(items) > 0 || want != "" && (len(items) == 0 || items[0].EventType != "incident."+want || items[0].Body != "中心 · 时序压缩失败") {
			t.Fatal("delivery", want, len(items), err)
		}
	}
	write(domain.MetricCompression)
	tick(1)
	if rows := list(); len(rows) != 1 || rows[0].Code != domain.PlatformCompress || !rows[0].CalendarMuted {
		t.Fatal("suppressed episode", len(rows))
	}
	deliver("")
	p.Config.Windows = []domain.AlertWindow{}
	publish()
	deliver("opened")
	tick(4)
	deliver("reminder")
	tick(4)
	deliver("escalated")
	write("")
	tick(2)
	if rows := list(); len(rows) != 1 || rows[0].Pending != 1 {
		t.Fatal("duplicate recovery evidence")
	}
	write("")
	tick(1)
	deliver("recovered")
	if len(list()) != 0 {
		t.Fatal("recovery")
	}
	if err := db.Exec("INSERT INTO mon_metric_pending(bucket) VALUES(?)", now.Truncate(5*time.Minute)).Error; err != nil {
		t.Fatal(err)
	}
	write(domain.MetricDeferred)
	tick(4)
	if len(list()) != 0 {
		t.Fatal("premature backlog or false cleanup alarm")
	}
	write(domain.MetricDeferred)
	tick(1)
	if rows := list(); len(rows) != 1 || rows[0].Code != domain.PlatformRefresh {
		t.Fatal("missing backlog")
	}

	// Force the remaining three alarm classes using isolated sample rows.
	if err := db.Exec("INSERT INTO mon_metric_storage(at,tier,bytes,chunks,compressed,before_bytes,after_bytes) SELECT at+interval '1 hour',tier,?,chunks,compressed,before_bytes,after_bytes FROM mon_metric_storage", int64(256)<<20).Error; err != nil {
		t.Fatal(err)
	}
	now = now.Add(time.Hour)
	write(domain.MetricCleanup)
	tick(1)
	if err := repo.RecordMaintenance(ctx, domain.MetricMaintenance{CheckedAt: &now, SampleFailed: true}); err != nil {
		t.Fatal(err)
	}
	tick(1)
	seen := map[string]bool{}
	for _, a := range list() {
		if a.NodeID == nil || a.Title == "" {
			t.Fatal("center ownership or title missing")
		}
		seen[a.Code] = true
		if a.Code == domain.PlatformCapacity && a.Level != "critical" {
			t.Fatal("exhaustion must be critical")
		}
	}
	for _, code := range []string{domain.PlatformRefresh, domain.PlatformCleanup, domain.PlatformSampling, domain.PlatformCapacity} {
		if !seen[code] {
			t.Fatal("missing", code)
		}
	}
	if len(seen) != 4 {
		t.Fatal("unexpected active incidents", seen)
	}
}
