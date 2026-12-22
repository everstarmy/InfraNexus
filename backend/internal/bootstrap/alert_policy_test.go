package bootstrap

import (
	"testing"
	"time"

	"github.com/google/uuid"

	"infranexus/internal/domain"
	"infranexus/internal/repository"
	"infranexus/internal/service"
)

func TestAlertPolicyLifecycle(t *testing.T) {
	f, _ := pollFixture(t)
	db := f.container.DB
	ctx := t.Context()
	const path = "/collection/alert-policy"
	read := func() domain.PolicyPage { return receivingOK[domain.PolicyPage](t, f.app, "GET", path, f.token, nil) }
	p := read().AlertPolicy
	if p.Revision != 0 || p.Config.Global != domain.DefaultAlertRules() {
		t.Fatal("defaults")
	}
	node := uuid.New()
	if err := db.Exec(`INSERT INTO mon_executor(id,kind,name,registration_status,public_key_fingerprint) VALUES(?,'satellite','east','approved','east')`, node).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec(`INSERT INTO mon_enrollment(id,node_id,generation,request_digest,csr,ca_fingerprint,key_fingerprint,state,requested_at,expires_at,decided_at,group_name)
 VALUES(gen_random_uuid(),?,1,'east','','test','test','approved',now(),now()+interval '1 hour',now()-interval '1 minute','east')`, node).Error; err != nil {
		t.Fatal(err)
	}
	check := func(status int) {
		t.Helper()
		if res := receivingRequest(t, f.app, "PUT", path, f.token, uuid.NewString(), p); res.Status != status {
			t.Fatal(res.Status, res.Message)
		}
	}
	p.Config.Global.RateClear = 90
	check(400)
	r := domain.DefaultAlertRules()
	p.Config.Global = r
	p.Config.Groups["unknown"] = r
	check(400)
	delete(p.Config.Groups, "unknown")
	r.Offline = 300
	p.Config.Groups["east"] = r
	p.Config.Global.Disk = 1600
	p.Config.Global.Repeat = 1
	p.Config.Global.Limit = 2
	p.Config.Global.Escalate = 2
	p.Config.Global.External = "critical"
	at := time.Now().UTC()
	window := domain.AlertWindow{Name: "更换磁盘", Start: at.Add(-time.Minute), End: at.Add(time.Hour)}
	p.Config.Windows = []domain.AlertWindow{window, window}
	check(200)
	check(409)
	if page := read(); page.Nodes["east"] != 1 || page.Revision != 1 || len(page.History) != 1 {
		t.Fatal("publish")
	}
	var owner uuid.UUID
	if err := db.Raw("SELECT id FROM mon_forward_operator LIMIT 1").Row().Scan(&owner); err != nil {
		t.Fatal(err)
	}
	route := domain.ForwardRoute{ID: uuid.New(), Revision: "policy", Rate: 5}
	if err := repository.NewForwardRepository(db).Change(ctx, route, owner, domain.ForwardCommand{Action: "enable"}); err != nil {
		t.Fatal(err)
	}
	free := int64(1500 << 20)
	monitor := func() domain.PlatformMonitor {
		return service.NewPlatformMonitor(repository.NewCollectionOverviewRepository(db), repository.NewPlatformRepository(db), true, func() *domain.NodeRuntime { return &domain.NodeRuntime{At: at, Free: &free} }, f.container.Logger, nil, nil)
	}
	m := monitor()
	tick := func(n int) {
		t.Helper()
		for range n {
			if err := m.Evaluate(ctx, at); err != nil {
				t.Fatal(err)
			}
			at = at.Add(15 * time.Second)
		}
	}
	list := func() domain.IncidentPage {
		return receivingOK[domain.IncidentPage](t, f.app, "GET", incidentPath+"?scope=platform", f.token, nil)
	}
	tick(1)
	page := list()
	if len(page.Items) != 1 || page.Platform.Muted != 1 || !page.Items[0].CalendarMuted || page.Items[0].Code != domain.PlatformDisk {
		t.Fatal("group and calendar", page.Items)
	}
	id := page.Items[0].ID
	inbox := repository.NewIncidentRepository(db)
	deliver := func(event string) {
		t.Helper()
		if err := db.Exec("UPDATE mon_incident_delivery SET next_at=now() WHERE state='pending'").Error; err != nil {
			t.Fatal(err)
		}
		items, err := inbox.Deliver(ctx)
		if err != nil || event == "" && len(items) > 0 || event != "" && (len(items) == 0 || items[0].EventType != "incident."+event) {
			t.Fatal("dispatch", event, len(items), err)
		}
	}
	deliver("")
	p.Revision++
	p.Config.Windows = p.Config.Windows[:1]
	check(200)
	tick(5)
	deliver("")
	p.Revision++
	window.Group = "east"
	p.Config.Windows = []domain.AlertWindow{window}
	check(200)
	deliver("opened")
	tick(4)
	deliver("reminder")
	if f.count(t, "mon_forward_job", "route_id", route.ID) != 0 {
		t.Fatal("warning leaked")
	}
	m = monitor()
	tick(4)
	deliver("escalated")
	if f.count(t, "mon_forward_job", "route_id", route.ID) != 1 {
		t.Fatal("critical not routed")
	}
	tick(4)
	receivingOK[bool](t, f.app, "POST", incidentPath+"/"+id.String()+"/actions", f.token, domain.IncidentAction{Action: "acknowledged", Note: "已接手"})
	deliver("")
	free = 3 << 30
	tick(2)
	deliver("recovered")
	remaining := list()
	if len(remaining.Items) != 1 || remaining.Items[0].Code != domain.PlatformOffline || !remaining.Items[0].Suppressed {
		t.Fatal("expected only the group maintenance incident after center recovery", remaining.Items)
	}
}
