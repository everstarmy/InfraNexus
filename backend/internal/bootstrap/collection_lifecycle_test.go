package bootstrap

import (
	"testing"
	"time"

	"github.com/google/uuid"

	"infranexus/internal/core/response"
	"infranexus/internal/domain"
)

func TestCollectionLifecycle(t *testing.T) {
	f := mountFixtureForKind(t, 1, 1, "optical_module")
	id := f.devices[0].ID
	const base = "/collection/"
	query := func() domain.CollectionDevice {
		return receivingOK[[]domain.CollectionDevice](t, f.app, "POST", base+"devices/query", f.token, map[string]any{"ids": []uuid.UUID{id}})[0]
	}
	submit := func(o domain.MountOrder) domain.MountOrder {
		return f.transition(t, o, "submit", f.token, domain.WorkOrderCommand{})
	}
	approve := func(o domain.MountOrder) domain.MountOrder {
		return f.transition(t, o, "approve", f.approver, domain.WorkOrderCommand{})
	}
	fact := func(o domain.MountOrder, result string) domain.MountOrder {
		return f.transition(t, o, "execution", f.token, domain.WorkOrderCommand{Facts: []domain.WorkOrderFactInput{{TaskID: o.Tasks[0].ID, DeviceID: &id, SubjectKey: id.String(), Outcome: result, EffectiveAt: time.Now(), NetworkVerified: true, Evidence: "确认现场"}}})
	}
	complete := func(o domain.MountOrder) {
		o = f.transition(t, o, "submit-acceptance", f.token, domain.WorkOrderCommand{})
		f.transition(t, o, "accept", f.acceptor, domain.WorkOrderCommand{})
	}
	mount := func(ip string) {
		complete(fact(approve(submit(f.createOrder(t, "上架", []domain.MountTarget{f.target(0, 0, 1, ip)}))), "installed"))
	}
	mount("10.41.0.10")
	var role domain.Role
	if err := f.container.DB.Where("code=?", "mount-approver").First(&role).Error; err != nil {
		t.Fatal(err)
	}
	grants := []string{"work-orders:change"}
	for _, route := range domain.MountRoutes() {
		if route.Permission == "approve" || route.Permission == "read" {
			grants = append(grants, domain.APIPermissionCode(route.Method, "/api/v1"+route.Path))
		}
	}
	expectCode(t, assignRolePermissions(t, f.app, f.token, role.ID, permissionIDs(t, f.container, grants...)), 200, response.CodeSuccess)
	create := func(kind string, payload any) domain.MountOrder {
		return submit(receivingOK[domain.MountOrder](t, f.app, "POST", "/work-orders", f.token, domain.WorkOrderCommand{Title: "联验", Tasks: []domain.WorkOrderTaskInput{{TaskType: kind, StageOrder: 1, Sequence: 1, Title: "执行", Payload: payload}}}))
	}
	configure := enableSwitch(t, f, query)
	move := approve(create(domain.TaskDeviceRelocate, domain.RelocateTaskPayload{Items: []domain.RelocateTarget{{DeviceID: id, RackID: f.racks[0], StartUnit: 6}}}))
	if d := query(); d.PauseOrderID == nil || *d.PauseOrderID != move.ID || !d.Enabled {
		t.Fatal("relocation lost pause or switch")
	}
	move = fact(move, "relocated")
	if d := query(); d.PauseOrderID == nil {
		t.Fatal("relocation resumed before acceptance")
	}
	complete(move)
	if d := query(); d.PauseOrderID != nil || !d.Enabled || d.Block != "" {
		t.Fatal("relocation acceptance did not resume collection")
	}

	offboard := func() domain.MountOrder {
		return create(domain.TaskDeviceOffboard, domain.OffboardTaskPayload{Destination: &domain.AssetLocation{WarehouseID: f.warehouse.ID}, Items: []domain.OffboardTarget{{DeviceID: id}}})
	}
	o := offboard()
	if d := query(); !d.Enabled || d.Block != "" || d.PauseOrderID != nil {
		t.Fatal("application paused collection")
	}
	o = approve(o)
	if d := query(); !d.Enabled || d.PauseOrderID == nil || *d.PauseOrderID != o.ID || d.Block == "" {
		t.Fatal("executing order did not pause")
	}
	configure(false, false)
	f.transition(t, o, "cancel", f.token, domain.WorkOrderCommand{Reason: "暂缓下架"})
	if d := query(); d.Enabled || d.PauseOrderID != nil {
		t.Fatal("cancel reset manual stop")
	}
	ip := create(domain.TaskDeviceManagementIP, domain.ManagementIPTaskPayload{Items: []domain.ManagementIPTarget{{DeviceID: id, Addresses: []domain.MountAddressPlan{{SubnetID: f.subnet.ID, Address: "10.41.0.20", Role: "primary_management", Port: "BMC"}}}}})
	complete(fact(approve(ip), "verified"))
	if d := query(); d.Enabled || len(d.AddressIDs) != 0 || len(d.Addresses) != 1 || d.Addresses[0].Address != "10.41.0.20" || d.Version != 3 {
		t.Fatal("address replacement retained old binding")
	}
	configure(false, true)
	o = approve(offboard())
	for _, result := range []string{"powered_off", "ips_released", "dismounted", "stored"} {
		o = fact(o, result)
	}
	complete(o)
	if d := query(); d.Enabled || len(d.AddressIDs) != 0 || d.PauseOrderID != nil {
		t.Fatal("offboard retained address or reset manual stop")
	}
	mount("10.41.0.20")
	d := query()
	if d.Enabled || len(d.AddressIDs) != 0 || d.Lifecycle != domain.DeviceInService {
		t.Fatal("remount resurrected old binding")
	}
	if f.count(t, "mon_endpoint_address", "endpoint_id", d.EndpointID) != 2 {
		t.Fatal("address history lost")
	}
}

func enableSwitch(t *testing.T, f mountFixture, query func() domain.CollectionDevice) func(bool, bool) {
	t.Helper()
	const base = "/collection/"
	id := f.devices[0].ID
	cred := receivingOK[domain.CollectionCredential](t, f.app, "POST", base+"credentials", f.token, map[string]string{"name": "测试", "kind": "password", "username": "reader", "secret": "test-only"})
	cat := receivingOK[domain.CollectionCatalog](t, f.app, "GET", base+"catalog", f.token, nil)
	row := query()
	var adapter uuid.UUID
	for _, candidate := range cat.Adapters {
		if candidate.Category == row.Category {
			adapter = candidate.ID
		}
	}
	receivingOK[domain.ModelBinding](t, f.app, "PUT", base+"model", f.token, domain.ModelBinding{ModelID: row.ModelID, AdapterID: adapter})
	configure := func(on bool, bind bool) {
		d := query()
		batch := domain.CollectionBatch{Devices: []domain.CollectionEdit{{DeviceID: id, Version: d.Version}}, Enabled: &on}
		if bind {
			batch.Devices[0].AddressIDs = []uuid.UUID{d.Addresses[0].ID}
			batch.CredentialID = &cred.ID
		}
		p := receivingOK[domain.CollectionPlan](t, f.app, "POST", base+"devices/preview", f.token, batch)
		if !p.Ready {
			t.Fatalf("blocked: %s", p.Items[0].Block)
		}
		batch.Preview = p.Preview
		receivingOK[domain.CollectionPlan](t, f.app, "POST", base+"devices/apply", f.token, batch)
	}
	configure(true, true)
	return configure
}
