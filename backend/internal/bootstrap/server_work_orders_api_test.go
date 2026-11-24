package bootstrap

import (
	"net/url"
	"testing"
	"time"

	"github.com/google/uuid"

	"infranexus/internal/core/response"
	"infranexus/internal/domain"
)

func TestServerWorkOrdersUpdateCurrentLedger(t *testing.T) {
	f := newMountFixture(t, 2, 1)
	devices := []uuid.UUID{f.devices[0].ID, f.devices[1].ID}
	warehouse := &domain.AssetLocation{WarehouseID: f.warehouse.ID}
	list := func(query string, want int64) []struct {
		domain.AssetDevice
		domain.DeviceLedgerInfo
	} {
		t.Helper()
		page := receivingOK[response.PageData[struct {
			domain.AssetDevice
			domain.DeviceLedgerInfo
		}]](t, f.app, "GET", "/assets/devices?category=server&"+query, f.token, nil)
		if page.Total != want {
			t.Fatalf("ledger filter %q returned %d, want %d", query, page.Total, want)
		}
		return page.Items
	}
	options := func(kind, search string) []domain.DeviceFilterOption {
		t.Helper()
		p := receivingOK[response.PageData[domain.DeviceFilterOption]](t, f.app, "GET",
			"/assets/devices/filter-options?kind="+kind+"&search="+url.QueryEscape(search), f.token, nil)
		return p.Items
	}
	create := func(kind string, opts *domain.WorkOrderOptions, targets ...domain.MountTarget) domain.MountOrder {
		t.Helper()
		return receivingOK[domain.MountOrder](t, f.app, "POST", "/work-orders", f.token,
			domain.MountChange{Kind: kind, Title: "服务器变更", Items: targets, Options: opts})
	}
	record := func(o domain.MountOrder, outcome string, network bool, ids ...uuid.UUID) domain.MountOrder {
		t.Helper()
		facts := make([]domain.MountFactInput, 0, len(ids))
		for _, id := range ids {
			facts = append(facts, domain.MountFactInput{DeviceID: id, Outcome: outcome,
				EffectiveAt: time.Now().UTC(), Evidence: "模拟现场核验", NetworkVerified: network})
		}
		return f.transition(t, o, "execution", f.token, domain.MountChange{Facts: facts})
	}
	approveAndStart := func(o domain.MountOrder) domain.MountOrder {
		t.Helper()
		o = f.transition(t, o, "approve", f.approver, domain.MountChange{})
		return f.transition(t, o, "start", f.token, domain.MountChange{})
	}
	complete := func(o domain.MountOrder) {
		t.Helper()
		o = f.transition(t, o, "submit-acceptance", f.token, domain.MountChange{})
		o = f.transition(t, o, "accept", f.token, domain.MountChange{})
		if o.State != domain.MountCompleted || f.count(t, "ast_ticket_device_claim", "order_id", o.ID) != 0 {
			t.Fatalf("work order not completed or still holding device claims: %s", o.State)
		}
	}

	memory := options("memory", "32GB")
	purchases := options("order", f.order.Number)
	racks := options("rack", "B6-A01")
	rooms := options("room", "上线机房")
	if len(memory) != 1 || len(purchases) != 1 || purchases[0].ID != f.order.ID ||
		len(racks) != 1 || racks[0].ID != f.racks[0] || len(rooms) != 1 {
		t.Fatalf("missing initialized filter options: %+v %+v %+v %+v", memory, purchases, racks, rooms)
	}
	scopedRacks := receivingOK[response.PageData[domain.DeviceFilterOption]](t, f.app, "GET",
		"/assets/devices/filter-options?kind=rack&room_id="+rooms[0].ID.String(), f.token, nil)
	if len(scopedRacks.Items) != 1 || scopedRacks.Items[0].ID != f.racks[0] {
		t.Fatalf("room-scoped rack options mismatch: %+v", scopedRacks.Items)
	}
	emptyRacks := receivingOK[response.PageData[domain.DeviceFilterOption]](t, f.app, "GET",
		"/assets/devices/filter-options?kind=rack&room_id="+uuid.NewString(), f.token, nil)
	if len(emptyRacks.Items) != 0 {
		t.Fatalf("unexpected racks for unrelated room: %+v", emptyRacks.Items)
	}
	expectCode(t, receivingRequest(t, f.app, "GET",
		"/assets/devices/filter-options?kind=room&room_id="+rooms[0].ID.String(), f.token, "", nil),
		400, response.CodeParamInvalid)
	list("memory_model_id="+memory[0].ID.String()+"&purchase_batch_id="+f.order.ID.String()+
		"&warehouse_id="+f.warehouse.ID.String()+"&lifecycle_state=in_stock", 2)
	expectCode(t, receivingRequest(t, f.app, "GET", "/assets/devices?management_ip=10.41", f.token,
		"", nil), 400, response.CodeParamInvalid)

	mount := f.createOrder(t, "两台上架", []domain.MountTarget{
		f.target(0, 0, 1, "10.41.0.10"), f.target(1, 0, 3, "10.41.0.11"),
	})
	mount = f.transition(t, mount, "submit", f.token, domain.MountChange{})
	complete(record(approveAndStart(mount), "installed", true, devices...))
	list("rack_id="+racks[0].ID.String()+"&room_id="+rooms[0].ID.String()+"&lifecycle_state=in_service", 2)

	ipOrder := create(domain.WorkOrderManagementIP, nil, f.target(0, 0, 1, "10.41.0.20"), f.target(1, 0, 3, "10.41.0.21"))
	ipOrder = f.transition(t, ipOrder, "submit", f.token, domain.MountChange{})
	expectCode(t, receivingRequest(t, f.app, "POST", mountPath(ipOrder)+"/approve", f.approver, uuid.NewString(),
		domain.MountChange{ExpectedVersion: ipOrder.Version}), 403, response.CodePermissionDenied)
	var approvalRole domain.Role
	if err := f.container.DB.Where("code = ?", "mount-approver").First(&approvalRole).Error; err != nil {
		t.Fatal(err)
	}
	grants := []string{"work-orders:change"}
	for _, route := range domain.MountRoutes() {
		if route.Permission == "approve" || route.Permission == "read" {
			grants = append(grants, domain.APIPermissionCode(route.Method, "/api/v1"+route.Path))
		}
	}
	expectCode(t, assignRolePermissions(t, f.app, f.token, approvalRole.ID, permissionIDs(t, f.container, grants...)),
		200, response.CodeSuccess)
	ipOrder = approveAndStart(ipOrder)
	list("management_ip=10.41.0.10", 1)
	list("management_ip=10.41.0.20", 0)
	complete(record(ipOrder, "verified", true, devices...))
	list("management_ip=10.41.0.10", 0)
	current := list("management_ip=10.41.0.20", 1)[0]
	if current.ID != devices[0] || len(current.ManagementIPs) != 1 || current.ManagementIPs[0].Address != "10.41.0.20" {
		t.Fatalf("management IP was not replaced in the current ledger: %+v", current.ManagementIPs)
	}

	installed := receivingOK[response.PageData[domain.WorkPartOption]](t, f.app, "GET",
		"/work-orders/options/parts/"+devices[0].String(), f.token, nil)
	if installed.Total != 16 {
		t.Fatalf("initial current configuration has %d DIMMs", installed.Total)
	}
	part := installed.Items[0]
	config := create(domain.WorkOrderConfiguration, &domain.WorkOrderOptions{Destination: warehouse},
		domain.MountTarget{DeviceID: devices[0], Parts: []domain.WorkPartChange{{PartID: part.ID, Operation: "remove"}}})
	config = f.transition(t, config, "submit", f.token, domain.MountChange{})
	complete(record(approveAndStart(config), "verified", false, devices[0]))
	current = list("management_ip=10.41.0.20", 1)[0]
	if len(current.Hardware) != 1 || current.Hardware[0].Quantity != 15 || current.ConfigurationVersion != 2 {
		t.Fatalf("removed DIMM still appears in current configuration: %+v", current.Hardware)
	}
	original := receivingOK[struct {
		Hardware []domain.HardwareGroup `json:"hardware"`
	}](t, f.app, "GET", "/assets/devices/"+devices[0].String()+"/original-configuration", f.token, nil)
	if len(original.Hardware) != 1 || original.Hardware[0].Quantity != 16 {
		t.Fatalf("configuration adjustment modified the receipt baseline: %+v", original.Hardware)
	}
	stock := receivingOK[response.PageData[domain.WorkPartOption]](t, f.app, "GET",
		"/work-orders/options/parts?search="+url.QueryEscape(part.InternalCode), f.token, nil)
	if stock.Total != 1 || stock.Items[0].ID != part.ID {
		t.Fatal("removed component missing from stock")
	}
	config = create(domain.WorkOrderConfiguration, nil,
		domain.MountTarget{DeviceID: devices[0], Parts: []domain.WorkPartChange{{PartID: part.ID, Operation: "install"}}})
	config = f.transition(t, config, "submit", f.token, domain.MountChange{})
	complete(record(approveAndStart(config), "verified", false, devices[0]))
	if current := list("management_ip=10.41.0.20", 1)[0]; current.ConfigurationVersion != 3 ||
		len(current.Hardware) != 1 || current.Hardware[0].Quantity != 16 {
		t.Fatalf("reinstalled part missing from current configuration: %+v", current.Hardware)
	}

	warranty := create(domain.WorkOrderWarranty, &domain.WorkOrderOptions{Warranty: &domain.WarrantyTerms{Months: 36}},
		domain.MountTarget{DeviceID: devices[0]}, domain.MountTarget{DeviceID: devices[1]})
	warranty = f.transition(t, warranty, "submit", f.token, domain.MountChange{})
	complete(record(approveAndStart(warranty), "verified", false, devices...))
	for _, row := range list("warranty_months=36&warranty_state=active", 2) {
		if row.Warranty.Months != 36 || row.Warranty.StartDate == nil || row.Warranty.EndDate == nil {
			t.Fatalf("warranty term was not applied: %+v", row.Warranty)
		}
		list("warranty_end_from="+string(*row.Warranty.EndDate)+"&warranty_end_to="+string(*row.Warranty.EndDate), 2)
	}

	offboard := create(domain.WorkOrderOffboard, &domain.WorkOrderOptions{Destination: warehouse}, domain.MountTarget{DeviceID: devices[0]})
	offboard = f.transition(t, offboard, "submit", f.token, domain.MountChange{})
	offboard = approveAndStart(offboard)
	expectCode(t, receivingRequest(t, f.app, "POST", mountPath(offboard)+"/execution", f.token, uuid.NewString(),
		domain.MountChange{ExpectedVersion: offboard.Version, Facts: []domain.MountFactInput{{
			DeviceID: devices[0], Outcome: "dismounted", EffectiveAt: time.Now().UTC(), Evidence: "尝试跳过下电和地址回收",
		}}}), 409, response.CodeResourceConflict)
	offboard = record(offboard, "powered_off", false, devices[0])
	list("management_ip=10.41.0.20", 1)
	offboard = record(offboard, "ips_released", true, devices[0])
	list("management_ip=10.41.0.20", 0)
	list("rack_id="+f.racks[0].String(), 2)
	offboard = record(offboard, "dismounted", false, devices[0])
	list("rack_id="+f.racks[0].String(), 1)
	complete(record(offboard, "stored", false, devices[0]))
	stored := list("lifecycle_state=in_stock&warehouse_id="+f.warehouse.ID.String(), 1)[0]
	if stored.ID != devices[0] || stored.CurrentRackID != nil || len(stored.ManagementIPs) != 0 ||
		len(stored.Hardware) != 1 || stored.Hardware[0].Quantity != 16 {
		t.Fatalf("incorrect offboard ledger position or configuration: %+v", stored)
	}
	positions := receivingOK[response.PageData[domain.MountPositionEvent]](t, f.app, "GET",
		"/work-orders/devices/"+devices[0].String()+"/position-history", f.token, nil)
	if positions.Items[0].State != "released" || positions.Items[0].OrderID != offboard.ID {
		t.Fatal("missing offboard position history")
	}
}
