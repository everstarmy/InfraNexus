package bootstrap

import (
	"bytes"
	"fmt"
	"io"
	"mime/multipart"
	"net/http/httptest"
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
	createTaskOrder := func(title string, tasks ...domain.WorkOrderTaskInput) domain.MountOrder {
		t.Helper()
		return receivingOK[domain.MountOrder](t, f.app, "POST", "/work-orders", f.token,
			domain.WorkOrderCommand{Title: title, Tasks: tasks})
	}
	record := func(o domain.MountOrder, taskIdx int, outcome string, network bool, ids ...uuid.UUID) domain.MountOrder {
		t.Helper()
		facts := make([]domain.WorkOrderFactInput, 0, len(ids))
		tid := o.Tasks[taskIdx].ID
		for _, id := range ids {
			did := id
			facts = append(facts, domain.WorkOrderFactInput{
				TaskID: tid, DeviceID: &did, SubjectKey: did.String(), Outcome: outcome,
				EffectiveAt: time.Now().UTC(), Evidence: "模拟现场核验", NetworkVerified: network,
			})
		}
		return f.transition(t, o, "execution", f.token, domain.WorkOrderCommand{Facts: facts})
	}
	approveAndStart := func(o domain.MountOrder) domain.MountOrder {
		t.Helper()
		o = f.transition(t, o, "approve", f.approver, domain.WorkOrderCommand{})
		if o.State != domain.MountExecuting {
			t.Fatalf("expected approve to enter executing immediately, got %s", o.State)
		}
		return o
	}
	complete := func(o domain.MountOrder) {
		t.Helper()
		o = f.transition(t, o, "submit-acceptance", f.token, domain.WorkOrderCommand{})
		o = f.transition(t, o, "accept", f.acceptor, domain.WorkOrderCommand{})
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
	mount = f.transition(t, mount, "submit", f.token, domain.WorkOrderCommand{})
	complete(record(approveAndStart(mount), 0, "installed", true, devices...))
	list("rack_id="+racks[0].ID.String()+"&room_id="+rooms[0].ID.String()+"&lifecycle_state=in_service", 2)

	ipOrder := createTaskOrder("调整管理地址", domain.WorkOrderTaskInput{
		TaskType: domain.TaskDeviceManagementIP, StageOrder: 1, Sequence: 1, Title: "更新主管理 IP",
		Payload: domain.ManagementIPTaskPayload{Items: []domain.ManagementIPTarget{
			{DeviceID: devices[0], Addresses: []domain.MountAddressPlan{{SubnetID: f.subnet.ID, Address: "10.41.0.20", Role: "primary_management", Port: "BMC"}}},
			{DeviceID: devices[1], Addresses: []domain.MountAddressPlan{{SubnetID: f.subnet.ID, Address: "10.41.0.21", Role: "primary_management", Port: "BMC"}}},
		}},
	})
	ipOrder = f.transition(t, ipOrder, "submit", f.token, domain.WorkOrderCommand{})
	expectCode(t, receivingRequest(t, f.app, "POST", mountPath(ipOrder)+"/approve", f.approver, uuid.NewString(),
		domain.WorkOrderCommand{ExpectedVersion: ipOrder.Version}), 403, response.CodePermissionDenied)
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
	complete(record(ipOrder, 0, "verified", true, devices...))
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
	catalogBefore := receivingOK[domain.WorkPartCatalog](t, f.app, "GET",
		"/work-orders/options/parts/"+devices[0].String()+"?mode=catalog", f.token, nil)
	if len(catalogBefore.InstalledParts) != 16 || len(catalogBefore.CompatibleModels) != 1 || catalogBefore.CompatibleModels[0].AvailableStock != 0 {
		t.Fatalf("unexpected initial part catalog: installed=%d compat=%+v", len(catalogBefore.InstalledParts), catalogBefore.CompatibleModels)
	}
	part := installed.Items[0]
	config := createTaskOrder("拆除内存", domain.WorkOrderTaskInput{
		TaskType: domain.TaskDeviceConfiguration, StageOrder: 1, Sequence: 1, Title: "拆下内存",
		Payload: domain.ConfigurationTaskPayload{
			Destination: warehouse,
			Items:       []domain.ConfigurationTarget{{DeviceID: devices[0], Parts: []domain.WorkPartChange{{PartID: part.ID, Operation: "remove"}}}},
		},
	})
	config = f.transition(t, config, "submit", f.token, domain.WorkOrderCommand{})
	complete(record(approveAndStart(config), 0, "verified", false, devices[0]))
	current = list("management_ip=10.41.0.20", 1)[0]
	if len(current.Hardware) != 1 || current.Hardware[0].Quantity != 15 || current.ConfigurationVersion != 2 {
		t.Fatalf("removed DIMM still appears in current configuration: %+v", current.Hardware)
	}
	catalogAfterRemove := receivingOK[domain.WorkPartCatalog](t, f.app, "GET",
		"/work-orders/options/parts/"+devices[0].String()+"?mode=catalog", f.token, nil)
	if len(catalogAfterRemove.InstalledParts) != 15 || len(catalogAfterRemove.CompatibleModels) != 1 || catalogAfterRemove.CompatibleModels[0].AvailableStock != 1 {
		t.Fatalf("expected removed part to increase compatible warehouse stock by +1: installed=%d compat=%+v",
			len(catalogAfterRemove.InstalledParts), catalogAfterRemove.CompatibleModels)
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
	config = createTaskOrder("回装内存", domain.WorkOrderTaskInput{
		TaskType: domain.TaskDeviceConfiguration, StageOrder: 1, Sequence: 1, Title: "加装内存",
		Payload: domain.ConfigurationTaskPayload{
			Items: []domain.ConfigurationTarget{{DeviceID: devices[0], Parts: []domain.WorkPartChange{{PartID: part.ID, Operation: "install"}}}},
		},
	})
	config = f.transition(t, config, "submit", f.token, domain.WorkOrderCommand{})
	complete(record(approveAndStart(config), 0, "verified", false, devices[0]))
	if current := list("management_ip=10.41.0.20", 1)[0]; current.ConfigurationVersion != 3 ||
		len(current.Hardware) != 1 || current.Hardware[0].Quantity != 16 {
		t.Fatalf("reinstalled part missing from current configuration: %+v", current.Hardware)
	}
	catalogAfterInstall := receivingOK[domain.WorkPartCatalog](t, f.app, "GET",
		"/work-orders/options/parts/"+devices[0].String()+"?mode=catalog", f.token, nil)
	if len(catalogAfterInstall.InstalledParts) != 16 || catalogAfterInstall.CompatibleModels[0].AvailableStock != 0 {
		t.Fatalf("expected reinstalled part to deduct compatible warehouse stock back to 0: installed=%d compat=%+v",
			len(catalogAfterInstall.InstalledParts), catalogAfterInstall.CompatibleModels)
	}

	planChange := func(id uuid.UUID, parts []domain.WorkPartChange, dest *domain.AssetLocation) domain.MountOrder {
		t.Helper()
		return createTaskOrder("硬件换件", domain.WorkOrderTaskInput{
			TaskType: domain.TaskDeviceConfiguration, StageOrder: 1, Sequence: 1, Title: "换件",
			Payload: domain.ConfigurationTaskPayload{Destination: dest, Items: []domain.ConfigurationTarget{{DeviceID: id, Parts: parts}}},
		})
	}
	completeChange := func(id uuid.UUID, parts []domain.WorkPartChange, dest *domain.AssetLocation) {
		t.Helper()
		o := planChange(id, parts, dest)
		o = f.transition(t, o, "submit", f.token, domain.WorkOrderCommand{})
		complete(record(approveAndStart(o), 0, "verified", false, id))
	}
	donor := receivingOK[domain.WorkPartCatalog](t, f.app, "GET", "/work-orders/options/parts/"+devices[1].String()+"?mode=catalog", f.token, nil).InstalledParts[0]
	completeChange(devices[1], []domain.WorkPartChange{{Operation: "remove", PartID: donor.ID}}, warehouse)
	direct := []domain.WorkPartChange{{Operation: "remove", PartID: part.ID, Repair: &domain.RepairPlan{
		Source: "vendor", Vendor: "维保商", Fault: "自检失败", Disposition: "vendor", Serial: "WARRANTY-DIRECT-1",
	}}}
	abandoned := planChange(devices[0], direct, nil)
	abandoned = f.transition(t, abandoned, "submit", f.token, domain.WorkOrderCommand{})
	f.transition(t, abandoned, "cancel", f.token, domain.WorkOrderCommand{Reason: "现场暂缓"})
	if f.count(t, "ast_warranty_repair", "order_id", abandoned.ID) != 0 || f.count(t, "part_item", "repair_order_id", abandoned.ID) != 0 {
		t.Fatal("canceled repair posted assets")
	}
	availableStock := func() int64 {
		t.Helper()
		var total int64
		if err := f.container.DB.Model(&domain.PartPlacement{}).Where("kind=?", "stored").Count(&total).Error; err != nil {
			t.Fatal(err)
		}
		return total
	}
	before := availableStock()
	if err := f.container.DB.Model(&domain.AssetDevice{}).Where("id=?", devices[0]).Updates(map[string]any{"warranty_start_date": "2000-01-01", "warranty_end_date": "2100-01-01", "warranty_contract_no": "SVC-123", "warranty_provider": "维保商", "warranty_sla": "4h"}).Error; err != nil {
		t.Fatal(err)
	}

	completeChange(devices[0], direct, nil)
	directQueue := receivingOK[response.PageData[domain.WarrantyRepairRow]](t, f.app, "GET", "/assets/warranty-replenishments", f.token, nil)
	if directQueue.Total != 0 || availableStock() != before {
		t.Fatal("vendor-supplied repair changed available stock or generated a reminder")
	}
	root := "/assets/devices/" + devices[0].String() + "/repairs"
	repairs := receivingOK[response.PageData[domain.WarrantyRepair]](t, f.app, "GET", root, f.token, nil)
	if repairs.Total != 1 || repairs.Items[0].RestockLocationID != nil {
		t.Fatal("unexpected direct replacement balance")
	}
	list("warranty_contract_no=SVC-123", 1)
	list("warranty_contract_no=missing", 0)
	directRepair := repairs.Items[0]
	checkRepairLink(t, f, devices[0], directRepair)
	if directRepair.Coverage == nil || directRepair.Coverage.Status != "active" || directRepair.Coverage.Terms.ContractNo != "SVC-123" || directRepair.Coverage.Terms.SLA != "4h" {
		t.Fatal("missing report-time coverage snapshot")
	}
	handling := func(row domain.WarrantyRepair, step, token string, extra map[string]any) domain.WarrantyRepair {
		t.Helper()
		input := map[string]any{"expected_version": row.Version, "reference": "signed receipt 123"}
		for k, v := range extra {
			input[k] = v
		}
		return receivingOK[domain.WarrantyRepair](t, f.app, "POST", root+"/"+row.ID.String()+"/"+step, token, input)
	}
	sent := handling(directRepair, "send", f.token, nil)
	returned := handling(sent, "return", f.token, map[string]any{"serial": "RMA-DISPOSAL", "location": warehouse})
	requested := handling(returned, "request", f.token, nil)
	base := root + "/" + requested.ID.String()
	self := receivingRequest(t, f.app, "POST", base+"/approve", f.token, uuid.NewString(), map[string]any{"reference": "self", "expected_version": requested.Version})
	if self.Status != 403 {
		t.Fatalf("self approval status %d", self.Status)
	}
	role := managedCreate[domain.Role](t, f.app, f.token, "/api/v1/roles", map[string]any{"name": "处置审批", "code": "repair-reviewer"})
	expectCode(t, assignRolePermissions(t, f.app, f.token, role.ID, permissionIDs(t, f.container, domain.APIPermissionCode("POST", "/api/v1/assets/devices/:id/repairs/:childID/approve"))), 200, response.CodeSuccess)
	_, reviewer := addUserWithExistingRole(t, f, role.ID, "disposal-reviewer")
	approved := handling(requested, "approve", reviewer, nil)
	var upload bytes.Buffer
	writer := multipart.NewWriter(&upload)
	if err := writer.WriteField("expected_version", fmt.Sprint(approved.Version)); err != nil {
		t.Fatal(err)
	}
	if err := writer.WriteField("reference", "handover: operator and recycler"); err != nil {
		t.Fatal(err)
	}
	file, err := writer.CreateFormFile("file", "certificate.pdf")
	if err != nil {
		t.Fatal(err)
	}
	const pdf = "%PDF-1.7\n%%EOF"
	if _, err = io.WriteString(file, pdf); err != nil {
		t.Fatal(err)
	}
	if err = writer.Close(); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest("POST", "/api/v1"+base+"/dispose", &upload)
	req.Header.Set("Authorization", f.token)
	req.Header.Set("Idempotency-Key", uuid.NewString())
	req.Header.Set("Content-Type", writer.FormDataContentType())
	res, err := f.app.Test(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != 200 {
		t.Fatalf("disposal status %d", res.StatusCode)
	}
	req = httptest.NewRequest("GET", "/api/v1"+base+"/content", nil)
	req.Header.Set("Authorization", f.token)
	res, err = f.app.Test(req)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := io.ReadAll(res.Body)
	res.Body.Close()
	if err != nil || res.StatusCode != 200 || string(raw) != pdf {
		t.Fatal("disposal certificate mismatch")
	}
	replacement := repairs.Items[0].InstalledID
	completeChange(devices[0], []domain.WorkPartChange{{Operation: "remove", PartID: replacement, Repair: &domain.RepairPlan{Source: "stock", Vendor: "维保商", Fault: "部件异常", Disposition: "quarantined", StockPartID: &donor.ID}}, {Operation: "install", PartID: donor.ID}}, warehouse)
	repairs = receivingOK[response.PageData[domain.WarrantyRepair]](t, f.app, "GET", root, f.token, nil)
	historyPath := "/collection/hardware-history/" + devices[0].String()
	history := receivingOK[domain.HardwareHistory](t, f.app, "GET", historyPath, f.token, nil)
	var action *uuid.UUID
	for _, a := range history.Allocations {
		if a.ID == replacement && a.EndedAt != nil {
			action = a.EndActionID
		}
	}
	if action == nil || len(history.Accepted) == 0 || history.Purchase == "" {
		t.Fatal("replacement did not preserve baseline and work action")
	}
	observed := domain.HardwareEvidence{ID: uuid.New(), DeviceID: devices[0], Version: 1, TaskID: uuid.New(), Source: "fixture", ObservedAt: time.Now(), LastSeenAt: time.Now()}
	if err := f.container.DB.Table("mon_hardware_history").Create(&observed).Error; err != nil {
		t.Fatal(err)
	}
	receivingOK[bool](t, f.app, "POST", historyPath+"/review", f.token, domain.HardwareReview{EvidenceID: observed.ID, ActionID: action, Note: "核对换件工单"})
	pending := repairs.Items[0]
	if repairs.Total != 2 || pending.InstalledID != donor.ID || pending.ReceivedID != nil || pending.RestockLocationID == nil {
		t.Fatal("expected open stock advance")
	}
	if availableStock() != before-1 {
		t.Fatal("warehouse advance did not consume one available spare")
	}
	if err := f.container.DB.Exec("UPDATE ast_warranty_repair SET created_at = CURRENT_TIMESTAMP - INTERVAL '3 days 2 hours' WHERE id=?", pending.ID).Error; err != nil {
		t.Fatal(err)
	}
	reminder := receivingOK[response.PageData[domain.WarrantyRepairRow]](t, f.app, "GET", "/assets/warranty-replenishments", f.token, nil)
	if len(reminder.Items) != 1 {
		t.Fatal("expected one reminder")
	}
	row := reminder.Items[0]
	if row.OrderID != pending.OrderID || row.OrderNumber == "" || row.Vendor != pending.Vendor || row.InstalledID != donor.ID || row.InstalledLabel == "" || row.WaitingDays != 3 {
		t.Fatalf("unexpected reminder: %+v", row)
	}
	pendingList := func() int64 {
		return receivingOK[response.PageData[domain.WarrantyRepair]](t, f.app, "GET", "/assets/warranty-replenishments", f.token, nil).Total
	}
	if pendingList() != 1 {
		t.Fatal("missing replenishment in queue")
	}
	endpoint := root + "/" + pending.ID.String() + "/receive"
	expectCode(t, receivingRequest(t, f.app, "POST", endpoint, f.token, uuid.NewString(), map[string]string{"serial": "WARRANTY-DIRECT-1"}), 409, response.CodeResourceConflict)
	if pendingList() != 1 {
		t.Fatal("unsuccessful receipt cleared the outstanding repair")
	}
	sent = handling(pending, "send", f.token, nil)
	returned = handling(sent, "return", f.token, map[string]any{"serial": "WARRANTY-RESTOCK-1", "location": warehouse})
	if returned.ReturnedPartID == nil || pendingList() != 1 || availableStock() != before-1 {
		t.Fatal("return incorrectly closed stock advance")
	}
	receipt := receivingOK[domain.WarrantyRepair](t, f.app, "POST", endpoint, f.token, map[string]string{"serial": "WARRANTY-RESTOCK-1"})
	if pendingList() != 0 || availableStock() != before {
		t.Fatal("received repair still in queue")
	}
	if receipt.ReceivedID == nil || *receipt.ReceivedID != *returned.ReturnedPartID {
		t.Fatal("missing received part")
	}
	received := receivingOK[struct {
		Placement domain.PartPlacement `json:"placement"`
	}](t, f.app, "GET", "/assets/components/"+receipt.ReceivedID.String(), f.token, nil)
	if received.Placement.Kind != "stored" || received.Placement.CustodyLocationID == nil || *received.Placement.CustodyLocationID != *pending.RestockLocationID {
		t.Fatal("replenishment was not received into original stock location")
	}
	duplicate := receivingRequest(t, f.app, "POST", endpoint, f.token, uuid.NewString(), map[string]string{"serial": "WARRANTY-RESTOCK-2"})
	expectCode(t, duplicate, 409, response.CodeResourceConflict)
	warranty := createTaskOrder("批量维保续约", domain.WorkOrderTaskInput{
		TaskType: domain.TaskDeviceWarranty, StageOrder: 1, Sequence: 1, Title: "更新 36 月维保",
		Payload: domain.WarrantyTaskPayload{
			Warranty: &domain.WarrantyTerms{Months: 36, ContractNo: "MA-1"},
			Items:    []domain.WarrantyTarget{{DeviceID: devices[0]}, {DeviceID: devices[1]}},
		},
	})
	warranty = f.transition(t, warranty, "submit", f.token, domain.WorkOrderCommand{})
	warranty = approveAndStart(warranty)
	if warranty.Tasks[0].ExecutionMode != domain.ExecutionModeAuto ||
		warranty.Tasks[0].State != domain.TaskCompleted ||
		warranty.Tasks[0].AutoExecStatus != "succeeded" {
		t.Fatalf("expected warranty task to auto-execute cleanly, got %+v", warranty.Tasks[0])
	}
	complete(warranty)
	for _, row := range list("warranty_months=36&warranty_state=active", 2) {
		if row.Warranty.Months != 36 || row.Warranty.StartDate == nil || row.Warranty.EndDate == nil {
			t.Fatalf("warranty term was not applied: %+v", row.Warranty)
		}
		list("warranty_end_from="+string(*row.Warranty.EndDate)+"&warranty_end_to="+string(*row.Warranty.EndDate), 2)
	}

	// A second maintenance contract wins even if its fixed end date is earlier.
	start, end := domain.AssetDate("2021-01-01"), domain.AssetDate("2022-01-01")
	renewal := createTaskOrder("第二份维保合同", domain.WorkOrderTaskInput{TaskType: domain.TaskDeviceWarranty, StageOrder: 1, Sequence: 1, Payload: domain.WarrantyTaskPayload{Warranty: &domain.WarrantyTerms{ContractNo: "MA-2", StartDate: &start, EndDate: &end}, Items: []domain.WarrantyTarget{{DeviceID: devices[0]}}}})
	renewal = f.transition(t, renewal, "submit", f.token, domain.WorkOrderCommand{})
	complete(approveAndStart(renewal))
	purchase := receivingOK[domain.ArrivalOrder](t, f.app, "GET", "/arrival-orders/"+f.order.ID.String(), f.token, nil)
	uploadTestContract(t, f.app, f.token, purchase.ID, purchase.Version, domain.WarrantyTerms{Months: 48})
	for i, id := range devices {
		detail := receivingOK[struct {
			Warranty  domain.WarrantyTerms    `json:"warranty"`
			Contracts []domain.DeviceContract `json:"contracts"`
		}](t, f.app, "GET", "/assets/devices/"+id.String(), f.token, nil)
		want := "MA-2"
		if i == 1 {
			want = "MA-1"
		}
		current := 0
		purchaseDocs := 0
		for _, c := range detail.Contracts {
			if c.Current {
				current++
				if c.Category != "maintenance" || c.Number != want {
					t.Fatalf("incorrect source: %+v", c)
				}
			}
			if c.Category == "purchase" {
				purchaseDocs++
			}
		}
		if current != 1 || purchaseDocs != 2 || len(detail.Contracts) != 4-i || detail.Warranty.ContractNo != want {
			t.Fatalf("device contract projection mismatch: %+v", detail)
		}
	}
	verifyBatchContractLinks(t, f, devices, renewal.Tasks[0].ID, warranty.Tasks[0].ID)
	checkWires := retainCabling(t, f, devices[0])
	offboard := createTaskOrder("下线第一台", domain.WorkOrderTaskInput{
		TaskType: domain.TaskDeviceOffboard, StageOrder: 1, Sequence: 1, Title: "下线回库",
		Payload: domain.OffboardTaskPayload{
			Destination: warehouse,
			Items:       []domain.OffboardTarget{{DeviceID: devices[0]}},
		},
	})
	offboard = f.transition(t, offboard, "submit", f.token, domain.WorkOrderCommand{})
	offboard = approveAndStart(offboard)
	did0 := devices[0]
	expectCode(t, receivingRequest(t, f.app, "POST", mountPath(offboard)+"/execution", f.token, uuid.NewString(),
		domain.WorkOrderCommand{ExpectedVersion: offboard.Version, Facts: []domain.WorkOrderFactInput{{
			TaskID: offboard.Tasks[0].ID, DeviceID: &did0, SubjectKey: did0.String(), Outcome: "dismounted", EffectiveAt: time.Now().UTC(), Evidence: "尝试跳过下电和地址回收",
		}}}), 409, response.CodeResourceConflict)
	offboard = record(offboard, 0, "powered_off", false, devices[0])
	list("management_ip=10.41.0.20", 1)
	offboard = record(offboard, 0, "ips_released", true, devices[0])
	list("management_ip=10.41.0.20", 0)
	list("rack_id="+f.racks[0].String(), 2)
	offboard = record(offboard, 0, "dismounted", false, devices[0])
	list("rack_id="+f.racks[0].String(), 1)
	complete(record(offboard, 0, "stored", false, devices[0]))
	checkWires(offboard)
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

func TestMultiTaskWorkOrderAndPartialCancel(t *testing.T) {
	f := newMountFixture(t, 2, 2)
	var center domain.Warehouse
	if err := f.container.DB.First(&center, "id = ?", f.warehouse.ID).Error; err != nil {
		t.Fatal(err)
	}
	// Grant approver work-orders:change so relocate/management_ip orders approve cleanly.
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

	// Setup a second security zone & room/rack/subnet to test cross-zone Wave 1 relocate + Wave 2 IP + Wave 3 manual.
	zoneB := managedCreate[domain.SecurityZone](t, f.app, f.token, "/api/v1/ipam/security-zones",
		map[string]any{"name": "测试核心区", "datacenter_id": center.DatacenterID})
	subnetB := managedCreate[domain.Subnet](t, f.app, f.token, "/api/v1/ipam/subnets", map[string]any{
		"name": "核心管理网", "network_scope_id": f.scope.ID, "security_zone_id": zoneB.ID,
		"cidr": "10.42.0.0/24", "gateway": "10.42.0.1", "usage_type": "bmc", "is_allocatable": true,
	})
	rackBPath := "/api/v1/locations/nodes/" + f.racks[1].String()
	rackB := decode[domain.LocationNode](t, call(t, f.app, "GET", rackBPath, f.token, nil).Data)
	expectCode(t, call(t, f.app, "PUT", rackBPath+"/security-zone", f.token,
		map[string]any{"version": rackB.Version, "security_zone_id": zoneB.ID}), 200, response.CodeSuccess)

	// Mount both devices first in rack 0 (Zone A).
	m := f.createOrder(t, "初始化上架", []domain.MountTarget{
		f.target(0, 0, 1, "10.41.0.10"),
		f.target(1, 0, 5, "10.41.0.11"),
	})
	m = f.transition(t, m, "submit", f.token, domain.WorkOrderCommand{})
	m = f.transition(t, m, "approve", f.approver, domain.WorkOrderCommand{})
	now := time.Now().UTC()
	d0, d1 := f.devices[0].ID, f.devices[1].ID
	m = f.transition(t, m, "execution", f.token, domain.WorkOrderCommand{Facts: []domain.WorkOrderFactInput{
		{TaskID: m.Tasks[0].ID, DeviceID: &d0, SubjectKey: d0.String(), Outcome: "installed", NetworkVerified: true, EffectiveAt: now, Evidence: "ok"},
		{TaskID: m.Tasks[0].ID, DeviceID: &d1, SubjectKey: d1.String(), Outcome: "installed", NetworkVerified: true, EffectiveAt: now, Evidence: "ok"},
	}})
	m = f.transition(t, m, "submit-acceptance", f.token, domain.WorkOrderCommand{})
	f.transition(t, m, "accept", f.acceptor, domain.WorkOrderCommand{})

	// 1. Multi-task cross-zone Wave 1 Relocate (dev 0 -> Rack B U1) + Wave 2 IP (Zone B) + Wave 3 Manual + Wave 1 Relocate (dev 1 overlapping Rack A U5 -> U6).
	checkWires := retainCabling(t, f, d1)
	multi := receivingOK[domain.MountOrder](t, f.app, "POST", "/work-orders", f.token, domain.WorkOrderCommand{
		Title: "多任务跨区迁柜与改IP",
		Tasks: []domain.WorkOrderTaskInput{
			{
				TaskType: domain.TaskDeviceRelocate, StageOrder: 1, Sequence: 1, Title: "Wave1 跨区迁柜",
				Payload: domain.RelocateTaskPayload{Items: []domain.RelocateTarget{{DeviceID: d0, RackID: f.racks[1], StartUnit: 1}}},
			},
			{
				TaskType: domain.TaskDeviceRelocate, StageOrder: 1, Sequence: 2, Title: "Wave1 同柜叠槽微调",
				Payload: domain.RelocateTaskPayload{Items: []domain.RelocateTarget{{DeviceID: d1, RackID: f.racks[0], StartUnit: 6}}},
			},
			{
				TaskType: domain.TaskDeviceManagementIP, StageOrder: 2, Sequence: 1, Title: "Wave2 更换管理地址",
				Payload: domain.ManagementIPTaskPayload{Items: []domain.ManagementIPTarget{{
					DeviceID:  d0,
					Addresses: []domain.MountAddressPlan{{SubnetID: subnetB.ID, Address: "10.42.0.10", Role: "primary_management", Port: "BMC"}},
				}}},
			},
			{
				TaskType: domain.TaskGenericManual, StageOrder: 3, Sequence: 1, Title: "Wave3 上线检查清单",
				Payload: domain.ManualTaskPayload{Items: []domain.ManualChecklistItem{
					{ItemKey: "cmdb_sync", Label: "确认监控和 CMDB 标签更新", Required: true},
				}},
			},
		},
	})
	multi = f.transition(t, multi, "submit", f.token, domain.WorkOrderCommand{})
	multi = f.transition(t, multi, "approve", f.approver, domain.WorkOrderCommand{})

	// Wave gating: attempting Wave 2 IP before Wave 1 finishes must return 409!
	expectCode(t, receivingRequest(t, f.app, "POST", mountPath(multi)+"/execution", f.token, uuid.NewString(),
		domain.WorkOrderCommand{ExpectedVersion: multi.Version, Facts: []domain.WorkOrderFactInput{{
			TaskID: multi.Tasks[2].ID, DeviceID: &d0, SubjectKey: d0.String(), Outcome: "verified", NetworkVerified: true, EffectiveAt: now, Evidence: "提前执行应被拒",
		}}}), 409, response.CodeResourceConflict)

	// Partial cancel Wave 1 Task 0 (relocate d0): cascades to Wave 2 Task 2 (management_ip d0) while keeping Wave 1 Task 1 (relocate d1) & Wave 3 manual!
	multi = f.transition(t, multi, "tasks/"+multi.Tasks[0].ID.String()+"/cancel", f.token, domain.WorkOrderCommand{Reason: "第一台暂不跨区迁移"})
	det := f.detail(t, multi)
	if det.Tasks[0].State != domain.TaskCanceled || det.Tasks[2].State != domain.TaskCanceled ||
		det.Tasks[1].State == domain.TaskCanceled || det.Tasks[3].State == domain.TaskCanceled {
		t.Fatalf("unexpected task states after partial cancel cascade: %+v", det.Tasks)
	}
	// Finish remaining Wave 1 relocate (d1 overlapping U5-U6 -> U6-U7) and Wave 3 manual checklist.
	multi = f.transition(t, multi, "execution", f.token, domain.WorkOrderCommand{Facts: []domain.WorkOrderFactInput{{
		TaskID: det.Tasks[1].ID, DeviceID: &d1, SubjectKey: d1.String(), Outcome: "relocated", EffectiveAt: now, Evidence: "同柜叠槽偏移完成",
	}}})
	multi = f.transition(t, multi, "execution", f.token, domain.WorkOrderCommand{Facts: []domain.WorkOrderFactInput{{
		TaskID: det.Tasks[3].ID, SubjectKey: "cmdb_sync", Outcome: "completed", EffectiveAt: now, Evidence: "CMDB 已同步",
	}}})
	multi = f.transition(t, multi, "submit-acceptance", f.token, domain.WorkOrderCommand{})
	multi = f.transition(t, multi, "accept", f.acceptor, domain.WorkOrderCommand{})
	checkWires(multi)
	if multi.State != domain.MountCompleted {
		t.Fatalf("expected multi-task order completed, got %s", multi.State)
	}
	// Verify d1 position history recorded BOTH released and in_use events for the single relocate accept!
	posD1 := receivingOK[response.PageData[domain.MountPositionEvent]](t, f.app, "GET",
		fmt.Sprintf("/work-orders/devices/%s/position-history", d1), f.token, nil)
	if posD1.Total < 3 || posD1.Items[0].StartUnit != 6 || posD1.Items[0].State != "in_use" {
		t.Fatalf("expected dual relocate position history on d1, got %+v", posD1.Items)
	}
}
