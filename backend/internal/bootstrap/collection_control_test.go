package bootstrap

import (
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"infranexus/internal/domain"
)

func TestCollectionControlAPI(t *testing.T) {
	f := mountFixtureForKind(t, 2, 1, "optical_module")
	const base = "/collection/"
	for _, path := range []string{"catalog", "credentials"} {
		if r := receivingRequest(t, f.app, "GET", base+path, f.approver, uuid.NewString(), nil); r.Status != 403 {
			t.Fatalf("unprivileged %s: %d", path, r.Status)
		}
	}
	ids := []uuid.UUID{f.devices[0].ID, f.devices[1].ID}
	targets := []domain.MountTarget{f.target(0, 0, 1, "10.41.0.10"), f.target(1, 0, 5, "10.41.0.11")}
	for i, address := range []string{"10.41.0.12", "10.41.0.13"} {
		targets[i].Addresses = append(targets[i].Addresses, domain.MountAddressPlan{SubnetID: f.subnet.ID, Address: address, Role: "backup_management", Port: "BMC2"})
	}
	order := f.createOrder(t, "采集接入", targets)
	task := order.Tasks[0].ID
	order = f.transition(t, order, "submit", f.token, domain.WorkOrderCommand{})
	order = f.transition(t, order, "approve", f.approver, domain.WorkOrderCommand{})
	facts := []domain.WorkOrderFactInput{}
	for _, id := range ids {
		facts = append(facts, domain.WorkOrderFactInput{TaskID: task, DeviceID: &id, SubjectKey: id.String(), Outcome: "installed", EffectiveAt: time.Now(), Evidence: "现场核对", NetworkVerified: true})
	}
	order = f.transition(t, order, "execution", f.token, domain.WorkOrderCommand{Facts: facts})
	order = f.transition(t, order, "submit-acceptance", f.token, domain.WorkOrderCommand{})
	f.transition(t, order, "accept", f.acceptor, domain.WorkOrderCommand{})
	query := func() []domain.CollectionDevice {
		return receivingOK[[]domain.CollectionDevice](t, f.app, "POST", base+"devices/query", f.token, map[string]any{"ids": ids})
	}
	rows := query()
	if len(rows) != 2 || rows[0].Adapter != "" || len(rows[0].Addresses) != 2 {
		t.Fatal("expected two unmapped devices and allocated addresses")
	}
	cred := receivingOK[domain.CollectionCredential](t, f.app, "POST", base+"credentials", f.token, map[string]string{"name": "只读", "kind": "password", "username": "user", "secret": "secret-sentinel"})
	cat := receivingOK[domain.CollectionCatalog](t, f.app, "GET", base+"catalog", f.token, nil)
	if len(cat.Nodes) != 1 || len(cat.Credentials) != 1 || len(cat.Adapters) != 3 {
		t.Fatal("missing catalog items")
	}
	mapping := domain.ModelBinding{ModelID: rows[0].ModelID, AdapterID: cat.Adapters[0].ID}
	receivingOK[domain.ModelBinding](t, f.app, "PUT", base+"model", f.token, mapping)
	if r := receivingRequest(t, f.app, "PUT", base+"model", f.token, uuid.NewString(), mapping); r.Status != 409 {
		t.Fatalf("stale model status %d", r.Status)
	}
	enabled := true
	batch := domain.CollectionBatch{CredentialID: &cred.ID, Enabled: &enabled}
	for _, d := range rows {
		batch.Devices = append(batch.Devices, domain.CollectionEdit{DeviceID: d.DeviceID, AddressIDs: []uuid.UUID{d.Addresses[0].ID, d.Addresses[1].ID}})
	}
	preview := func() domain.CollectionPlan {
		return receivingOK[domain.CollectionPlan](t, f.app, "POST", base+"devices/preview", f.token, batch)
	}
	apply := func(status int) {
		t.Helper()
		r := receivingRequest(t, f.app, "POST", base+"devices/apply", f.token, uuid.NewString(), batch)
		if r.Status != status || strings.Contains(string(r.Data), "sentinel") {
			t.Fatalf("apply expected %d got %d %s", status, r.Status, r.Message)
		}
	}
	batch.Devices[0].AddressIDs[0] = rows[1].Addresses[0].ID
	bad := preview()
	if bad.Ready {
		t.Fatal("cross-device IP accepted")
	}
	batch.Preview = bad.Preview
	apply(409)
	batch.Devices[0].AddressIDs[0] = rows[0].Addresses[0].ID
	plan := preview()
	if !plan.Ready {
		t.Fatalf("unexpected block: %s", plan.Items[0].Block)
	}
	batch.Preview = plan.Preview
	receivingOK[domain.CollectionCredential](t, f.app, "POST", base+"credentials/"+cred.ID.String()+"/rotate", f.token, map[string]any{"version": 1, "username": "new", "secret": "new-sentinel"})
	apply(409)
	if query()[0].Version != 0 {
		t.Fatal("stale preview changed configuration")
	}
	if p := preview(); p.Ready {
		batch.Preview = p.Preview
	} else {
		t.Fatalf("not ready: %v %v", p.Items[0].Block, p.Items[1].Block)
	}
	apply(200)
	apply(409)
	for _, row := range query() {
		if row.Version != 1 || !row.Enabled || row.Failback != "sticky" || len(row.AddressIDs) != 2 || row.ValidationLevel != "replay" {
			t.Fatalf("configuration missing: %d addresses", len(row.AddressIDs))
		}
	}
	batch.CredentialID = nil
	batch.Enabled = nil
	for i := range batch.Devices {
		edit := &batch.Devices[i]
		edit.Version = 1
		edit.AddressIDs[0], edit.AddressIDs[1] = edit.AddressIDs[1], edit.AddressIDs[0]
	}
	batch.Preview = preview().Preview
	apply(200)
	for i, row := range query() {
		var old []uuid.UUID
		if err := f.container.DB.Raw("SELECT ip_address_id FROM mon_endpoint_address WHERE endpoint_id=? AND valid_until IS NOT NULL ORDER BY priority", row.EndpointID).Scan(&old).Error; err != nil {
			t.Fatal(err)
		}
		if len(old) != 2 || len(row.AddressIDs) != 2 || old[0] != rows[i].Addresses[0].ID || old[1] != row.AddressIDs[0] || old[0] != row.AddressIDs[1] || !row.Enabled || row.Version != 2 {
			t.Fatal("address order or history lost")
		}
	}
	batch.Enabled = &enabled
	refs := receivingOK[[]domain.CollectionCredential](t, f.app, "GET", base+"credentials", f.token, nil)
	if len(refs) != 1 || refs[0].References != 2 {
		t.Fatal("credential impact count missing")
	}
	receivingOK[domain.CollectionCredential](t, f.app, "POST", base+"credentials/"+cred.ID.String()+"/revoke", f.token, map[string]int{"version": 2})
	enabled = false
	batch.CredentialID = nil
	for i := range batch.Devices {
		batch.Devices[i].AddressIDs = nil
		batch.Devices[i].Version = 3
	}
	if p := preview(); p.Ready {
		batch.Preview = p.Preview
	} else {
		t.Fatalf("not ready: %v %v", p.Items[0].Block, p.Items[1].Block)
	}
	apply(200)
	for _, row := range query() {
		if row.Enabled || row.Version != 4 {
			t.Fatal("stop failed")
		}
	}

	// Simulate a shared endpoint, then stop only one target.
	db := f.container.DB
	current := query()
	endpoint := current[0].EndpointID
	if err := db.Exec("UPDATE mon_endpoint SET enabled=true WHERE id=?", endpoint).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec("UPDATE mon_endpoint_device SET endpoint_id=? WHERE device_id=?", endpoint, current[1].DeviceID).Error; err != nil {
		t.Fatal(err)
	}
	batch.Devices = batch.Devices[:1]
	batch.Devices[0].Version = 4
	batch.Failback = "immediate"
	if preview().Ready {
		t.Fatal("single member changed the shared failback policy")
	}
	batch.Failback = ""
	stop := preview()
	if !stop.Ready || len(stop.Items) != 1 || len(stop.Items[0].SharedAssets) != 2 || !slices.Contains(stop.Items[0].SharedAssets, current[1].AssetCode) {
		t.Fatal("shared preview missing peer")
	}
	batch.Preview = stop.Preview
	apply(200)
	check := query()
	if check[0].Enabled || !check[1].Enabled || check[0].Targets != 2 {
		t.Fatal("stopping one member changed the shared endpoint")
	}
}
