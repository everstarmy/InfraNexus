package bootstrap

import (
	"context"
	"io"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"infranexus/internal/core/requestmeta"
	"infranexus/internal/domain"
	"infranexus/internal/repository"
)

func pollFixture(t *testing.T, serials ...string) (mountFixture, domain.CollectionDevice) {
	t.Helper()
	return equipmentPollFixture(t, "optical_module", serials...)
}
func equipmentPollFixture(t *testing.T, kind string, serials ...string) (mountFixture, domain.CollectionDevice) {
	t.Helper()
	return mountedPollFixture(t, kind, false, serials...)
}
func mountedPollFixture(t *testing.T, kind string, backup bool, serials ...string) (mountFixture, domain.CollectionDevice) {
	t.Helper()
	f := mountFixtureForKind(t, 1, 1, kind, serials...)
	id := f.devices[0].ID
	target := f.target(0, 0, 1, "10.41.0.10")
	if backup {
		target.Addresses = append(target.Addresses, domain.MountAddressPlan{SubnetID: f.subnet.ID, Address: "10.41.0.11", Role: "backup_management", Port: "BMC2"})
	}
	o := f.createOrder(t, "采集回放", []domain.MountTarget{target})
	o = f.transition(t, o, "submit", f.token, domain.WorkOrderCommand{})
	o = f.transition(t, o, "approve", f.approver, domain.WorkOrderCommand{})
	o = f.transition(t, o, "execution", f.token, domain.WorkOrderCommand{Facts: []domain.WorkOrderFactInput{{TaskID: o.Tasks[0].ID, DeviceID: &id, SubjectKey: id.String(), Outcome: "installed", EffectiveAt: time.Now(), NetworkVerified: true, Evidence: "模拟上架"}}})
	o = f.transition(t, o, "submit-acceptance", f.token, domain.WorkOrderCommand{})
	f.transition(t, o, "accept", f.acceptor, domain.WorkOrderCommand{})
	query := func() domain.CollectionDevice {
		return receivingOK[[]domain.CollectionDevice](t, f.app, "POST", "/collection/devices/query", f.token, map[string]any{"ids": []uuid.UUID{id}})[0]
	}
	enableSwitch(t, f, query)
	if backup {
		d := query()
		if len(d.Addresses) != 2 {
			t.Fatal("management allocations")
		}
		batch := domain.CollectionBatch{Devices: []domain.CollectionEdit{{DeviceID: id, Version: d.Version, AddressIDs: []uuid.UUID{d.Addresses[0].ID, d.Addresses[1].ID}}}}
		plan := receivingOK[domain.CollectionPlan](t, f.app, "POST", "/collection/devices/preview", f.token, batch)
		if !plan.Ready {
			t.Fatal("management address preview")
		}
		batch.Preview = plan.Preview
		receivingOK[domain.CollectionPlan](t, f.app, "POST", "/collection/devices/apply", f.token, batch)
	}
	return f, query()
}

type testPollDriver struct {
	release chan struct{}
	manual  chan bool
}

func (d testPollDriver) Supports(_ domain.CollectionDevice, c domain.Capability) bool {
	return c == domain.Configuration
}
func (d testPollDriver) Collect(ctx context.Context, target domain.PollTarget) domain.PollResult {
	if requestmeta.OperatorID(ctx) != "" {
		select {
		case d.manual <- requestmeta.TaskID(ctx) != "" && requestmeta.RequestID(ctx) == "receiving-test-request" && target.Policy.IntervalSeconds == 77:
		case <-ctx.Done():
			return domain.PollResult{Failure: domain.PollTimeout}
		}
		select {
		case <-ctx.Done():
		case <-d.release:
		}
	}
	return domain.PollResult{Observation: &domain.EquipmentObservation{ObservedAt: time.Now().UTC(), Source: "fixture", Health: "unknown"}}
}

func runPollDriver(t *testing.T, f mountFixture, d domain.PollDriver) {
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	go func() { defer close(done); f.container.Polls.Run(ctx, d) }()
	t.Cleanup(func() { cancel(); <-done })
}

func requestPoll(t *testing.T, f mountFixture, d domain.CollectionDevice) domain.PollRecord {
	t.Helper()
	return requestCapability(t, f, d, domain.Configuration)
}
func requestCapability(t *testing.T, f mountFixture, d domain.CollectionDevice, c domain.Capability) domain.PollRecord {
	t.Helper()
	input := map[string]any{"device_id": d.DeviceID, "version": d.Version, "capability": c}
	until := time.Now().Add(5 * time.Second)
	for {
		r := receivingRequest(t, f.app, "POST", "/collection/tasks", f.token, uuid.NewString(), input)
		if r.Status == 200 {
			return decode[domain.PollRecord](t, r.Data)
		}
		if r.Status != 409 || time.Now().After(until) {
			t.Fatalf("submit %d %s", r.Status, r.Message)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func waitPoll(t *testing.T, f mountFixture, id uuid.UUID) domain.PollRecord {
	t.Helper()
	until := time.Now().Add(15 * time.Second)
	for time.Now().Before(until) {
		r := receivingOK[domain.PollRecord](t, f.app, "GET", "/collection/tasks/"+id.String(), f.token, nil)
		if r.FinishedAt != nil {
			return r
		}
		time.Sleep(100 * time.Millisecond)
	}
	t.Fatal("poll did not finish")
	return domain.PollRecord{}
}

func TestPollRuntime(t *testing.T) {
	f, d := pollFixture(t)
	const path = "/collection/policies"
	rows := receivingOK[[]domain.PollPolicy](t, f.app, "GET", path, f.token, nil)
	if len(rows) != 5 {
		t.Fatal("missing policies")
	}
	p := domain.PollPolicy{Scope: d.DeviceID.String(), Capability: domain.Configuration, Enabled: true, IntervalSeconds: 77, TimeoutSeconds: 30}
	receivingOK[bool](t, f.app, "PUT", path, f.token, p)
	if r := receivingRequest(t, f.app, "PUT", path, f.token, uuid.NewString(), p); r.Status != 409 {
		t.Fatal("stale policy accepted")
	}
	driver := testPollDriver{make(chan struct{}), make(chan bool, 1)}
	runPollDriver(t, f, driver)
	task := requestPoll(t, f, d)
	if task.Deadline.Sub(task.QueuedAt) != 90*time.Second || task.ID != requestPoll(t, f, d).ID {
		t.Fatal("manual deadline or deduplication")
	}
	select {
	case ok := <-driver.manual:
		if !ok {
			t.Fatal("lost correlation or policy")
		}
	case <-time.After(8 * time.Second):
		t.Fatal("driver not called")
	}
	if _, err := repository.NewPollRepository(f.container.DB).Task(t.Context(), uuid.New(), task.ID); err == nil {
		t.Fatal("another owner read task")
	}
	close(driver.release)
	final := waitPoll(t, f, task.ID)
	overview := receivingOK[domain.CollectionOverview](t, f.app, "GET", "/collection/overview?view=tasks&search="+task.ID.String(), f.token, nil)
	if overview.Center == nil || overview.Center.Heap <= 0 || overview.CenterDurations.Count == 0 || len(overview.Tasks) != 1 || overview.Tasks[0].DurationMS == nil {
		t.Fatal("missing center metrics")
	}
	if final.State != "succeeded" || final.StartedAt == nil {
		t.Fatalf("state %s %s", final.State, final.Reason)
	}
	req := httptest.NewRequest("GET", "/api/v1/collection/tasks/"+task.ID.String(), nil)
	req.Header.Set("Authorization", f.token)
	req.Header.Set("Accept", "text/event-stream")
	req.Header.Set("Last-Event-ID", task.ID.String()+"-queued")
	res, err := f.app.Test(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	body, err := io.ReadAll(res.Body)
	if err != nil || !strings.Contains(string(body), "event: collection.task") || !strings.Contains(string(body), "succeeded") || strings.Contains(string(body), "fingerprint") {
		t.Fatal("SSE snapshot missing or private data exposed")
	}
	// Force a transaction rollback after the successful reading above.
	if err := f.container.DB.Exec("ALTER TABLE ast_equipment_observation ADD CONSTRAINT reject_new_observations CHECK(false) NOT VALID").Error; err != nil {
		t.Fatal(err)
	}
	rejected := requestPoll(t, f, d)
	if failed := waitPoll(t, f, rejected.ID); failed.State != "failed" || failed.Reason != "storage" {
		t.Fatalf("observation rollback: %s %s", failed.State, failed.Reason)
	}

}

type periodicDriver struct {
	started chan struct{}
	release chan struct{}
}

func (d periodicDriver) Supports(_ domain.CollectionDevice, c domain.Capability) bool {
	return c == domain.Health
}
func (d periodicDriver) Collect(ctx context.Context, _ domain.PollTarget) domain.PollResult {
	select {
	case d.started <- struct{}{}:
	case <-ctx.Done():
		return domain.PollResult{Failure: domain.PollTimeout}
	}
	select {
	case <-d.release:
	case <-ctx.Done():
	}
	return domain.PollResult{}
}

func TestPollPeriodicRevocation(t *testing.T) {
	f, d := pollFixture(t)
	const path = "/collection/policies"
	p := domain.PollPolicy{Scope: d.Category, Capability: domain.Health, Enabled: true, IntervalSeconds: 1, TimeoutSeconds: 30}
	receivingOK[bool](t, f.app, "PUT", path, f.token, p)
	driver := periodicDriver{make(chan struct{}, 1), make(chan struct{})}
	runPollDriver(t, f, driver)
	select {
	case <-driver.started:
	case <-time.After(10 * time.Second):
		t.Fatal("periodic task not dispatched")
	}
	p.Enabled = false
	p.Version = 1
	receivingOK[bool](t, f.app, "PUT", path, f.token, p)
	close(driver.release)
	until := time.Now().Add(6 * time.Second)
	for time.Now().Before(until) {
		var count int64
		if err := f.container.DB.Table("mon_poll_task").Where("device_id=? AND actor_id IS NULL AND state='canceled' AND reason='stale'", d.DeviceID).Count(&count).Error; err != nil {
			t.Fatal(err)
		}
		if count == 1 {
			return
		}
		time.Sleep(100 * time.Millisecond)
	}
	t.Fatal("in-flight result not rejected after policy changed")
}

type identityOnly struct{}

func (identityOnly) Supports(d domain.CollectionDevice, c domain.Capability) bool {
	return c == domain.Probe
}
func (identityOnly) Collect(_ context.Context, t domain.PollTarget) domain.PollResult {
	if t.Serial == "" || t.Policy.Capability != domain.Probe {
		return domain.PollResult{Failure: domain.PollIdentity}
	}
	return domain.PollResult{AddressID: t.Device.AddressIDs[0]}
}

func TestConnectionWithoutObservation(t *testing.T) {
	f, d := pollFixture(t)
	ctx := t.Context()
	paths, err := repository.NewFOSPaths(f.container.DB).Paths(ctx, d)
	if err != nil || len(paths) != 1 || paths[0].ID != d.AddressIDs[0] || paths[0].Port != 443 || paths[0].EncryptedPayload == "" || paths[0].CredentialID != d.CredentialID {
		t.Fatalf("invalid execution path: %T", err)
	}
	disabled := false
	batch := domain.CollectionBatch{Devices: []domain.CollectionEdit{{DeviceID: d.DeviceID, Version: d.Version}}, Enabled: &disabled}
	batch.Preview = receivingOK[domain.CollectionPlan](t, f.app, "POST", "/collection/devices/preview", f.token, batch).Preview
	applied := receivingOK[domain.CollectionPlan](t, f.app, "POST", "/collection/devices/apply", f.token, batch)
	runPollDriver(t, f, identityOnly{})
	until := time.Now().Add(5 * time.Second)
	for {
		rows := receivingOK[[]domain.CollectionDevice](t, f.app, "POST", "/collection/devices/query", f.token, map[string]any{"ids": []uuid.UUID{d.DeviceID}})
		if rows[0].CanProbe && len(rows[0].Runnable) == 0 {
			break
		}
		if time.Now().After(until) {
			t.Fatal("inactive endpoint unavailable for probe")
		}
		time.Sleep(20 * time.Millisecond)
	}
	cmd := map[string]any{"device_id": d.DeviceID, "version": d.Version}
	if result := receivingRequest(t, f.app, "POST", "/collection/test", f.token, uuid.NewString(), cmd); result.Status != 409 {
		t.Fatal("stale connection test accepted")
	}
	cmd["version"] = applied.Items[0].Version
	report := receivingOK[domain.ProbeReport](t, f.app, "POST", "/collection/test", f.token, cmd)
	if report.AddressID != d.AddressIDs[0] || report.Failure != "" {
		t.Fatal("test did not report verified address")
	}
	for _, table := range []string{"mon_poll_task", "mon_sample", "mon_fos_event", "ast_equipment_observation"} {
		if f.count(t, table, "device_id", d.DeviceID) != 0 {
			t.Fatalf("test changed %s", table)
		}
	}
}
