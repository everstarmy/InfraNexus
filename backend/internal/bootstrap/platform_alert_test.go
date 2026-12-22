package bootstrap

import (
	"testing"
	"time"

	"github.com/google/uuid"
	"infranexus/internal/domain"
	"infranexus/internal/repository"
	"infranexus/internal/service"
)

func TestPlatformDelivery(t *testing.T) {
	f, d := pollFixture(t)
	ctx := t.Context()
	db := f.container.DB
	inbox := repository.NewIncidentRepository(db)
	platform := repository.NewPlatformRepository(db)
	var owner uuid.UUID
	if err := db.Raw("SELECT id FROM mon_forward_operator LIMIT 1").Row().Scan(&owner); err != nil {
		t.Fatal(err)
	}
	forward := repository.NewForwardRepository(db)
	route := domain.ForwardRoute{ID: uuid.New(), Revision: "test", Rate: 5}
	deviceRoute := domain.ForwardRoute{ID: uuid.New(), Revision: "only-device", Rate: 5, DeviceID: &d.DeviceID}
	for _, v := range []domain.ForwardRoute{route, deviceRoute} {
		if err := forward.Change(ctx, v, owner, domain.ForwardCommand{Action: "enable"}); err != nil {
			t.Fatal(err)
		}
	}
	at := time.Now().UTC().Truncate(time.Second)
	free := int64(900 << 20)
	m := service.NewPlatformMonitor(repository.NewCollectionOverviewRepository(db), platform, true, func() *domain.NodeRuntime { return &domain.NodeRuntime{At: at, Since: at.Add(-time.Hour), Free: &free} }, f.container.Logger, nil, nil)
	run := func() {
		t.Helper()
		if err := m.Evaluate(ctx, at); err != nil {
			t.Fatal(err)
		}
	}
	list := func(q string) domain.IncidentPage {
		return receivingOK[domain.IncidentPage](t, f.app, "GET", incidentPath+q, f.token, nil)
	}
	run()
	run()
	rows := list("?scope=platform")
	if rows.Platform == nil || rows.Platform.Active != 1 || len(rows.Items) != 1 || rows.Items[0].Code != domain.PlatformDisk || rows.Items[0].NodeID == nil || *rows.Items[0].NodeID != d.NodeID || len(list("?scope=device").Items) != 0 {
		t.Fatal("scope", rows.Items)
	}
	id := rows.Items[0].ID
	act := func(action string, ref uuid.UUID) {
		receivingOK[bool](t, f.app, "POST", incidentPath+"/"+id.String()+"/actions", f.token, domain.IncidentAction{Action: action, Reference: ref, Note: "维护测试", Until: time.Now().Add(time.Hour)})
	}
	act("acknowledged", uuid.Nil)
	act("maintenance", uuid.Nil)
	detail := list("?id=" + id.String())
	if len(detail.Holds) != 1 || !detail.Items[0].Suppressed {
		t.Fatal("maintenance")
	}
	deliver := func(want string) {
		t.Helper()
		if err := db.Exec("UPDATE mon_incident_delivery SET next_at=now() WHERE state='pending'").Error; err != nil {
			t.Fatal(err)
		}
		notifications, err := inbox.Deliver(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if want == "" && len(notifications) != 0 || want != "" && (len(notifications) == 0 || notifications[0].EventType != "incident."+want || notifications[0].Body != "中心 · 磁盘空间不足") {
			t.Fatal("delivery", want, len(notifications))
		}
		if want != "" {
			job, err := forward.Claim(ctx, route)
			if err != nil || job.Event != want || job.Node != d.NodeID.String() {
				t.Fatal("forward", want, job.Event, err)
			}
			if err = forward.Finish(ctx, job, "accepted"); err != nil {
				t.Fatal(err)
			}
		}
	}
	deliver("")
	act("release", detail.Holds[0].ID)
	deliver("opened")
	at = at.Add(15 * time.Second)
	run()
	deliver("")
	free = 300 << 20
	at = at.Add(15 * time.Second)
	run()
	deliver("escalated")
	if a := list("?id=" + id.String()).Items[0]; a.Level != "critical" || a.State != "acknowledged" {
		t.Fatal("escalation")
	}
	free = 3 << 30
	at = at.Add(15 * time.Second)
	run()
	run()
	if list("?id=" + id.String()).Items[0].Pending != 1 {
		t.Fatal("recovery debounce")
	}
	at = at.Add(15 * time.Second)
	run()
	deliver("recovered")
	deliver("")
	if len(list("?scope=platform").Items) != 0 || list("?id=" + id.String()).Items[0].State != "recovered" {
		t.Fatal("recovery")
	}
	if f.count(t, "mon_forward_job", "route_id", route.ID) != 3 || f.count(t, "mon_forward_job", "route_id", deviceRoute.ID) != 0 {
		t.Fatal("route scope")
	}
}

func TestPlatformAutomaticFailures(t *testing.T) {
	f, d := pollFixture(t)
	db := f.container.DB
	if err := db.Exec(`INSERT INTO mon_poll_task(id,device_id,endpoint_id,version,capability,fingerprint,state,queued_at,started_at,deadline,finished_at,duration_ms)
 SELECT gen_random_uuid(),b.device_id,b.endpoint_id,e.version,'probe','load','failed',
 now()-i*interval '2 seconds',now()-i*interval '2 seconds',now()-i*interval '2 seconds'+interval '10 seconds',now()-i*interval '2 seconds'+interval '1 second',1000
 FROM mon_endpoint_device b JOIN mon_endpoint e ON e.id=b.endpoint_id CROSS JOIN generate_series(1,20) i WHERE b.device_id=? AND b.is_default`, d.DeviceID).Error; err != nil {
		t.Fatal(err)
	}
	m := service.NewPlatformMonitor(repository.NewCollectionOverviewRepository(db), repository.NewPlatformRepository(db), true, nil, f.container.Logger, nil, nil)
	at := time.Now().UTC()
	for i := range 21 {
		if err := m.Evaluate(t.Context(), at.Add(time.Duration(i)*15*time.Second)); err != nil {
			t.Fatal(err)
		}
	}
	page := receivingOK[domain.IncidentPage](t, f.app, "GET", incidentPath+"?scope=platform", f.token, nil)
	codes := map[string]bool{}
	for _, a := range page.Items {
		codes[a.Code] = true
	}
	if !codes[domain.PlatformRate] || !codes[domain.PlatformStale] || len(page.Items) != 2 {
		t.Fatal(codes)
	}
}
