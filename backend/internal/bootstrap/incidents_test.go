package bootstrap

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"
	"gorm.io/datatypes"

	"infranexus/internal/domain"
	"infranexus/internal/repository"
	"infranexus/internal/service"
)

const incidentPath = "/collection/incidents"

func checkRepairLink(t *testing.T, f mountFixture, device uuid.UUID, repair domain.WarrantyRepair) {
	t.Helper()
	id := uuid.New()
	at := repair.CreatedAt.Add(-time.Hour)
	if err := f.container.DB.Create(&domain.Incident{ID: id, DeviceID: device, Code: "disk", Resource: "disk1", Rule: "standard", Level: "critical", FirstAt: at, LastAt: at, State: "open", Required: 1, Occurrences: 1}).Error; err != nil {
		t.Fatal(err)
	}
	path := incidentPath + "/" + id.String() + "/actions"
	in := domain.IncidentAction{Action: "repair", Note: "关联维修待复核", Reference: uuid.New()}
	if receivingRequest(t, f.app, "POST", path, f.token, uuid.NewString(), in).Status != 409 {
		t.Fatal("invalid repair accepted")
	}
	in.Reference = repair.ID
	receivingOK[bool](t, f.app, "POST", path, f.token, in)
	page := receivingOK[domain.IncidentPage](t, f.app, "GET", incidentPath+"?id="+id.String(), f.token, nil)
	if page.Items[0].State != "open" || *page.Items[0].RepairID != repair.ID {
		t.Fatal("repair auto-closed")
	}
	parent := uuid.New()
	if err := f.container.DB.Create(&domain.Incident{ID: parent, DeviceID: f.devices[1].ID, Code: "unreachable", Resource: "device", Rule: "standard", Level: "critical", FirstAt: at, LastAt: at, State: "open", Required: 1, Occurrences: 1}).Error; err != nil {
		t.Fatal(err)
	}
	receivingOK[bool](t, f.app, "POST", path, f.token, domain.IncidentAction{Action: "dependency", Note: "上游失联", Reference: parent, Until: time.Now().Add(time.Hour)})
	read := func() domain.Incident {
		return receivingOK[domain.IncidentPage](t, f.app, "GET", incidentPath+"?id="+id.String(), f.token, nil).Items[0]
	}
	if !read().Suppressed {
		t.Fatal("missing dependency")
	}
	receivingOK[bool](t, f.app, "POST", incidentPath+"/"+parent.String()+"/actions", f.token, domain.IncidentAction{Action: "closed", Note: "复核上游恢复"})
	if a := read(); a.Suppressed || a.State != "open" {
		t.Fatal("dependency recovery changed child")
	}

}

func checkIncidentFlow(t *testing.T, f mountFixture, row domain.PassiveRecord, id uuid.UUID) {
	t.Helper()
	db := f.container.DB
	detail := func() domain.IncidentPage {
		return receivingOK[domain.IncidentPage](t, f.app, "GET", incidentPath+"?id="+id.String(), f.token, nil)
	}
	act := func(action string, ref uuid.UUID) {
		receivingOK[bool](t, f.app, "POST", incidentPath+"/"+id.String()+"/actions", f.token, domain.IncidentAction{Action: action, Reference: ref, Note: "fixture", Until: time.Now().Add(time.Hour)})
	}
	act("acknowledged", uuid.Nil)
	act("maintenance", uuid.Nil)
	act("rule", uuid.Nil)
	p := detail()
	if len(p.Holds) != 2 || !p.Items[0].Suppressed || p.Items[0].State != "acknowledged" || len(p.Steps) != 6 {
		t.Fatalf("holds %+v", p)
	}
	notices := service.NewNotificationService(repository.NewNotificationRepository(db))
	worker := service.NewIncidentService(repository.NewIncidentRepository(db), notices, f.container.Logger)
	var recipient uuid.UUID
	if err := db.Raw("SELECT recipient_id FROM mon_incident_delivery LIMIT 1").Row().Scan(&recipient); err != nil {
		t.Fatal(err)
	}
	events, stop := notices.Subscribe(recipient)
	defer stop()
	dispatch := func() {
		t.Helper()
		if err := db.Exec("UPDATE mon_incident_delivery SET next_at=now() WHERE state='pending'").Error; err != nil {
			t.Fatal(err)
		}
		if err := worker.Dispatch(t.Context()); err != nil {
			t.Fatal(err)
		}
	}
	dispatch()
	if len(events) > 0 {
		t.Fatal("sent during maintenance")
	}
	act("release", p.Holds[0].ID)
	if !detail().Items[0].Suppressed {
		t.Fatal("premature release")
	}
	dispatch()
	if len(events) > 0 {
		t.Fatal("sent under remaining suppression")
	}
	act("release", p.Holds[1].ID)
	// A saturated inbox must not lose the pending event.
	if err := db.Exec(`WITH seed AS (
 INSERT INTO mon_incident_outbox(id,incident_id,event,state) SELECT gen_random_uuid(),?,'fixture-'||i,'routed' FROM generate_series(1,20) i RETURNING id)
 INSERT INTO mon_incident_delivery(id,event_id,recipient_id,expires_at,state,finished_at)
 SELECT gen_random_uuid(),id,?,now()+interval '1 day','delivered',now() FROM seed`, id, recipient).Error; err != nil {
		t.Fatal(err)
	}
	dispatch()
	if len(events) > 0 {
		t.Fatal("rate exceeded")
	}
	if err := db.Exec("UPDATE mon_incident_delivery SET finished_at=now()-interval '2 minutes' WHERE recipient_id=? AND state='delivered'", recipient).Error; err != nil {
		t.Fatal(err)
	}
	for _, state := range []string{"expired", "revoked"} {
		delivery := uuid.New()
		expires := time.Now().Add(time.Hour)
		if state == "expired" {
			expires = time.Now().Add(-time.Hour)
		}
		if err := db.Exec("INSERT INTO mon_incident_delivery(id,event_id,recipient_id,expires_at) SELECT ?,id,?,? FROM mon_incident_outbox WHERE incident_id=? AND event='opened'", delivery, uuid.New(), expires, id).Error; err != nil {
			t.Fatal(err)
		}
		dispatch()
		var actual string
		if err := db.Raw("SELECT state FROM mon_incident_delivery WHERE id=?", delivery).Row().Scan(&actual); err != nil || actual != state {
			t.Fatal(state, actual, err)
		}
	}
	dispatch()
	if len(events) != 1 {
		t.Fatal("dedup", len(events))
	}
	n := (<-events).Notification
	if n.EventType != "incident.opened" || *n.ResourceID != id || f.count(t, "sys_notification", "id", n.ID) != 1 {
		t.Fatal("SSE before durable commit")
	}
	if detail().Items[0].Suppressed {
		t.Fatal("still suppressed")
	}
	send := func(at time.Time, clear bool, seconds int) {
		row.ID = uuid.New()
		row.Received = at.Add(time.Second)
		row.Sample = datatypes.NewJSONType(domain.PassiveSample{Variables: []domain.PassiveVariable{{OID: "timestamp", Value: at.Format(time.RFC3339Nano)}}})
		row.Analysis = datatypes.NewJSONType(domain.PassiveAnalysis{Events: []domain.PassiveOutput{{Key: "link", Resource: "port-1", Level: "critical", Text: "fixture", Recovery: clear, TransientSeconds: seconds}}})
		if err := repository.NewPassiveRepository(db).Store(t.Context(), row, row.ID.String(), 0, 0); err != nil {
			t.Fatal(err)
		}
	}
	at := time.Now().UTC()
	send(at.Add(-time.Hour), true, 0)
	if detail().Steps[0].Action != "late" || detail().Items[0].State != "acknowledged" {
		t.Fatal("late clear")
	}
	send(at, true, 0)
	results := make(chan error, 4)
	for range 4 {
		go func() { results <- worker.Dispatch(t.Context()) }()
	}
	for range 4 {
		if err := <-results; err != nil {
			t.Fatal(err)
		}
	}
	if detail().Items[0].State != "recovered" {
		t.Fatal("paired clear")
	}
	dispatch()
	if len(events) != 1 || (<-events).Notification.EventType != "incident.recovered" {
		t.Fatal("missing recovery")
	}
	send(at.Add(time.Millisecond), false, 0)
	send(at.Add(2*time.Millisecond), true, 0)
	send(at.Add(3*time.Millisecond), false, 1)
	active := receivingOK[domain.IncidentPage](t, f.app, "GET", incidentPath, f.token, nil)
	if len(active.Items) != 1 || active.Items[0].ID == id {
		t.Fatal("recurrence")
	}
	id = active.Items[0].ID
	time.Sleep(1050 * time.Millisecond)
	dispatch()
	if len(events) > 0 {
		t.Fatal("obsolete alert sent")
	}
	if !detail().Items[0].Suppressed {
		t.Fatal("flapping")
	}
	if err := repository.NewIncidentRepository(db).Sweep(t.Context()); err != nil || detail().Items[0].State != "recovered" {
		t.Fatal("expiry", err)
	}
}

type healthDriver chan domain.PollResult

func (d healthDriver) Supports(_ domain.CollectionDevice, c domain.Capability) bool {
	return c == domain.Health
}

func (d healthDriver) Collect(ctx context.Context, target domain.PollTarget) domain.PollResult {
	select {
	case r := <-d:
		r.ObservedAt = time.Now().UTC()
		r.Observation.ObservedAt = r.ObservedAt
		return r
	case <-ctx.Done():
		return domain.PollResult{Failure: domain.PollTimeout}
	}
}

func TestIncidentHealth(t *testing.T) {
	f, d := pollFixture(t)
	ctx := t.Context()
	repo := repository.NewForwardRepository(f.container.DB)
	var owner uuid.UUID
	if err := f.container.DB.Raw("SELECT id FROM mon_forward_operator LIMIT 1").Row().Scan(&owner); err != nil {
		t.Fatal(err)
	}
	route := domain.ForwardRoute{ID: uuid.New(), Revision: "test", Rate: 1, Critical: true, DeviceID: &d.DeviceID}
	if err := repo.Change(ctx, route, owner, domain.ForwardCommand{Action: "enable"}); err != nil {
		t.Fatal(err)
	}
	driver := make(healthDriver, 1)
	runPollDriver(t, f, driver)
	step := func(status string, complete bool, alerts []domain.EquipmentAlert, want int) {
		t.Helper()
		r := domain.PollResult{CompleteAlerts: complete, Observation: &domain.EquipmentObservation{Health: status, Source: "fixture", Alerts: &alerts}}
		if complete {
			r.Hardware = &[]domain.ObservedPart{{Kind: "fan", Slot: "1", Serial: "A"}, {Kind: "power-supply", Slot: "1", Serial: "B"}}
		}
		driver <- r
		task := waitPoll(t, f, requestCapability(t, f, d, domain.Health).ID)
		if task.State != "succeeded" {
			t.Fatal(task.State, task.Reason)
		}
		page := receivingOK[domain.IncidentPage](t, f.app, "GET", incidentPath, f.token, nil)
		if len(page.Items) != want {
			t.Fatalf("%s got %+v", status, page.Items)
		}
	}
	step("critical", true, []domain.EquipmentAlert{{Code: "disk", Subject: "1", Level: "warning", Message: "failed"}}, 2)
	job, err := repo.Claim(ctx, route)
	if err != nil || job.Event != "opened" || job.Code != "device.health" {
		t.Fatal(job, err)
	}
	if err = repo.Finish(ctx, job, "accepted"); err != nil {
		t.Fatal(err)
	}
	step("healthy", false, []domain.EquipmentAlert{}, 2)
	step("healthy", true, []domain.EquipmentAlert{}, 1)
	step("healthy", true, []domain.EquipmentAlert{}, 0)
	if next, err := repo.Claim(ctx, route); err != nil || next.ID != uuid.Nil {
		t.Fatal("rate limit", err)
	}
	page, err := repo.Page(ctx, []domain.ForwardRoute{route}, 0)
	var count int
	for _, j := range page.Jobs {
		if j.RouteID == route.ID {
			count++
			if j.Event == "recovered" && j.State != "pending" {
				t.Fatal(j)
			}
		}
	}
	if err != nil || count != 2 {
		t.Fatal(page, err)
	}
	if err = f.container.DB.Exec("UPDATE mon_forward_attempt SET started_at=now()-interval '2 minutes'").Error; err != nil {
		t.Fatal(err)
	}
	if err = f.container.DB.Exec("UPDATE mon_forward_job SET next_at=now()").Error; err != nil {
		t.Fatal(err)
	}
	next, err := repo.Claim(ctx, route)
	if err != nil || next.Event != "recovered" || next.IncidentID != job.IncidentID {
		t.Fatal(next, err)
	}
}
