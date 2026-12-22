package bootstrap

import (
	"testing"
	"time"

	"github.com/google/uuid"

	"infranexus/internal/core/response"
	"infranexus/internal/domain"
)

func TestPortLifecycle(t *testing.T) {
	for kind, slot := range map[string]string{"hba": "PCI-1", "nic": "PCI-2", "controller": "CTRL-A", "optical_module": "FC-0"} {
		t.Run(kind, func(t *testing.T) { testPortReplacement(t, kind, slot) })
	}
}
func testPortReplacement(t *testing.T, kind, slot string) {
	f := mountFixtureForKind(t, 1, 1, kind)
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
	device := f.devices[0].ID
	expectCode(t, receivingRequest(t, f.app, "GET", "/assets/ports/history", f.approver, "", nil), 403, response.CodePermissionDenied)
	db := f.container.DB
	location := &domain.AssetLocation{WarehouseID: f.warehouse.ID}
	root := "/assets/devices/" + device.String() + "/ports"
	list := func() []domain.DevicePort {
		return receivingOK[[]domain.DevicePort](t, f.app, "GET", root, f.token, nil)
	}
	history := func(key string) []domain.PortHistoryRow {
		return receivingOK[domain.AssetRows[domain.PortHistoryRow]](t, f.app, "GET", "/assets/ports/history?search="+key, f.token, nil).Items
	}
	var verifyWired func(func() apiResult)
	change := func(parts []domain.WorkPartChange, dest *domain.AssetLocation, fail bool) domain.MountOrder {
		t.Helper()
		order := receivingOK[domain.MountOrder](t, f.app, "POST", "/work-orders", f.token, domain.WorkOrderCommand{Title: "端口换件", Tasks: []domain.WorkOrderTaskInput{{Title: "换件", TaskType: domain.TaskDeviceConfiguration, StageOrder: 1, Sequence: 1, Payload: domain.ConfigurationTaskPayload{Destination: dest, Items: []domain.ConfigurationTarget{{DeviceID: device, Parts: parts}}}}}})
		order = f.transition(t, order, "submit", f.token, domain.WorkOrderCommand{})
		order = f.transition(t, order, "approve", f.approver, domain.WorkOrderCommand{})
		order = f.transition(t, order, "execution", f.token, domain.WorkOrderCommand{Facts: []domain.WorkOrderFactInput{{TaskID: order.Tasks[0].ID, DeviceID: &device, SubjectKey: device.String(), Outcome: "verified", EffectiveAt: time.Now().UTC(), Evidence: "模拟现场记录"}}})
		order = f.transition(t, order, "submit-acceptance", f.token, domain.WorkOrderCommand{})
		key := uuid.NewString()
		accept := func() apiResult {
			return receivingRequest(t, f.app, "POST", mountPath(order)+"/accept", f.acceptor, key, domain.WorkOrderCommand{ExpectedVersion: order.Version})
		}
		if verifyWired != nil {
			verifyWired(accept)
			verifyWired = nil
		}
		if fail {
			before := list()
			if err := db.Exec("ALTER TABLE cab_termination ADD CONSTRAINT test_failure CHECK(channel=0) NOT VALID").Error; err != nil {
				t.Fatal(err)
			}
			if res := accept(); res.Status == 200 {
				t.Fatal("failed port insert accepted")
			}
			if after := list(); len(after) != len(before) || before[1].ID != after[1].ID || f.count(t, "ast_warranty_repair", "order_id", order.ID) != 0 {
				t.Fatal("partial change")
			}
			if err := db.Exec("ALTER TABLE cab_termination DROP CONSTRAINT test_failure").Error; err != nil {
				t.Fatal(err)
			}
		}
		for range 2 {
			expectCode(t, accept(), 200, response.CodeSuccess)
		}
		return order
	}
	parts := receivingOK[domain.WorkPartCatalog](t, f.app, "GET", "/work-orders/options/parts/"+device.String()+"?mode=catalog", f.token, nil).InstalledParts
	first, stock := parts[0].ID, parts[1].ID
	change([]domain.WorkPartChange{{PartID: first, Operation: "remove"}, {PartID: stock, Operation: "remove"}}, location, false)
	install := change([]domain.WorkPartChange{{PartID: first, Operation: "install", SlotKey: slot}}, nil, false)
	before := list()
	if len(before) == 0 || kind != "optical_module" && len(before) != 3 {
		t.Fatalf("missing ports %+v", before)
	}
	target := before[len(before)-1]
	if kind != "optical_module" && target.PartItemID == nil {
		t.Fatal("expected card port")
	}
	row := map[string]any{"device_id": device, "port_id": target.ID, "termination_id": target.Terminations[0].ID, "number": target.Terminations[0].Number, "expected_version": 0, "source": "现场", "observed_at": time.Now().UTC(), "wwpn": "100000000012abcd", "mac": "", "module_sn": "", "link_state": "up", "license_state": "unknown", "occupancy": "occupied", "reservation": "unknown"}
	receivingOK[map[string]any](t, f.app, "POST", "/assets/ports/import", f.token, map[string]any{"items": []any{row}})
	const cab = "/assets/cabling/"
	if kind == "hba" {
		// Simulate a card with an integrated LC connector in this isolated fixture.
		if err := db.Exec("UPDATE cab_device_port SET connector_type='LC' WHERE id=?", target.ID).Error; err != nil {
			t.Fatal(err)
		}
		type result struct {
			ID uuid.UUID `json:"id"`
		}
		cable := receivingOK[result](t, f.app, "POST", cab+"cables", f.token, domain.CabCableInput{Code: "HBA-1", Kind: "patch", Media: "OS2", LengthM: 1, CoreCount: 1, ConnectorA: "LC", ConnectorB: "LC", Polarity: "straight"})
		ends := receivingOK[domain.AssetRows[domain.CabEnd]](t, f.app, "GET", cab+"ends?cable_id="+cable.ID.String(), f.token, nil)
		plug := cab + "ends/" + ends.Items[0].ID.String() + "/"
		connection := receivingOK[result](t, f.app, "POST", plug+"connect", f.token, map[string]any{"expected_version": 1, "termination_id": target.Terminations[0].ID, "evidence": "换件前插接"})
		verifyWired = func(accept func() apiResult) {
			if res := accept(); res.Status != 409 {
				t.Fatalf("expected wired card conflict, got %d", res.Status)
			}
			receivingOK[result](t, f.app, "POST", plug+"disconnect", f.token, map[string]any{"expected_version": 2, "connection_id": connection.ID, "evidence": "换件拔出"})
		}
	}
	direct := change([]domain.WorkPartChange{{PartID: first, Operation: "remove", Repair: &domain.RepairPlan{Source: "vendor", Vendor: "厂商", Fault: "更换", Disposition: "vendor", Serial: "PORT-NEW"}}}, nil, kind != "optical_module")
	if kind == "hba" {
		logs := receivingOK[domain.AssetRows[domain.CabConnection]](t, f.app, "GET", cab+"connections?search="+target.ID.String(), f.token, nil)
		if logs.Total != 1 || logs.Items[0].RemovalNote != "换件拔出" {
			t.Fatal("lost retired port connection")
		}
	}
	var repair domain.WarrantyRepair
	if err := db.Table("ast_warranty_repair").First(&repair, "order_id=?", direct.ID).Error; err != nil {
		t.Fatal(err)
	}
	after := list()
	if len(after) != len(before) || after[0].ID != before[0].ID || after[0].Terminations[0].ID != before[0].Terminations[0].ID {
		t.Fatal("fixed identity changed")
	}
	old := history(first.String())
	if len(old) == 0 || old[0].ValidUntil == nil || old[0].EndOrder != direct.Number || old[0].StartOrder != install.Number {
		t.Fatalf("missing historical order %+v", old)
	}
	at := old[0].ValidUntil.UTC()
	if len(history(first.String()+"&as_of="+at.Format(time.RFC3339Nano))) != 0 || len(history(first.String()+"&as_of="+at.Add(-time.Microsecond).Format(time.RFC3339Nano))) == 0 {
		t.Fatal("incorrect half-open history")
	}
	if len(history("10:00:00:00:00:12:ab:cd")) != 1 {
		t.Fatal("old WWPN lost")
	}
	current := receivingOK[domain.AssetRows[domain.PortLedgerRow]](t, f.app, "GET", "/assets/ports?search=100000000012abcd", f.token, nil)
	if kind != "optical_module" {
		if current.Total != 0 || after[2].ID == target.ID || *after[2].PartItemID != repair.InstalledID || !after[2].ValidFrom.Equal(*old[0].ValidUntil) {
			t.Fatal("new card inherited identity")
		}
	} else if current.Total != 1 || current.Items[0].InstalledModuleSN != "PORT-NEW" || current.Items[0].PortID != target.ID {
		t.Fatalf("module not replaced %+v", current)
	}
	swap := change([]domain.WorkPartChange{{PartID: repair.InstalledID, Operation: "remove", Repair: &domain.RepairPlan{Source: "stock", Vendor: "厂商", Fault: "故障", Disposition: "quarantined", StockPartID: &stock}}, {PartID: stock, Operation: "install"}}, location, false)
	final := history(stock.String())
	if len(final) == 0 || final[0].SlotKey != slot || final[0].StartOrder != swap.Number || final[0].ValidUntil != nil || len(list()) != len(before) {
		t.Fatalf("stock %+v", final)
	}
}
