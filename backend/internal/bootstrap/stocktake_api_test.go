package bootstrap

import (
	"testing"
	"time"

	"github.com/google/uuid"

	"infranexus/internal/core/response"
	"infranexus/internal/domain"
)

func TestDiskStocktakeWithRepairMovements(t *testing.T) {
	f := mountFixtureForKind(t, 1, 1, "disk")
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
	shelf := managedCreate[domain.Shelf](t, f.app, f.token, "/api/v1/locations/shelves", map[string]any{"name": "盘点货架", "warehouse_id": f.warehouse.ID, "layer_count": 2})
	bin := managedCreate[domain.Bin](t, f.app, f.token, "/api/v1/locations/bins", map[string]any{"name": "盘点库位", "shelf_id": shelf.ID, "layer": 1})
	other := managedCreate[domain.Bin](t, f.app, f.token, "/api/v1/locations/bins", map[string]any{"name": "相邻库位", "shelf_id": shelf.ID, "layer": 2})
	loc := &domain.AssetLocation{WarehouseID: f.warehouse.ID, BinID: &bin.ID}
	parts := receivingOK[domain.WorkPartCatalog](t, f.app, "GET", "/work-orders/options/parts/"+device.String()+"?mode=catalog", f.token, nil).InstalledParts
	change := func(changes []domain.WorkPartChange, dest *domain.AssetLocation) {
		t.Helper()
		order := receivingOK[domain.MountOrder](t, f.app, "POST", "/work-orders", f.token, domain.WorkOrderCommand{Title: "盘点现场换件", Tasks: []domain.WorkOrderTaskInput{{Title: "换件", TaskType: domain.TaskDeviceConfiguration, StageOrder: 1, Sequence: 1, Payload: domain.ConfigurationTaskPayload{Destination: dest, Items: []domain.ConfigurationTarget{{DeviceID: device, Parts: changes}}}}}})
		order = f.transition(t, order, "submit", f.token, domain.WorkOrderCommand{})
		order = f.transition(t, order, "approve", f.approver, domain.WorkOrderCommand{})
		order = f.transition(t, order, "execution", f.token, domain.WorkOrderCommand{Facts: []domain.WorkOrderFactInput{{TaskID: order.Tasks[0].ID, DeviceID: &device, SubjectKey: device.String(), Outcome: "verified", EffectiveAt: time.Now().UTC(), Evidence: "现场确认"}}})
		order = f.transition(t, order, "submit-acceptance", f.token, domain.WorkOrderCommand{})
		f.transition(t, order, "accept", f.acceptor, domain.WorkOrderCommand{})
	}
	change([]domain.WorkPartChange{{PartID: parts[0].ID, Operation: "remove"}, {PartID: parts[1].ID, Operation: "remove"}}, loc)
	const policies = "/assets/disk-stock-policies"
	var revision domain.CatalogRevision
	if err := f.container.DB.Table("part_model_revision").First(&revision, "id=?", f.partRev).Error; err != nil {
		t.Fatal(err)
	}
	input := map[string]any{"model_id": revision.ModelID, "location": loc, "minimum": 2}
	policy := receivingOK[domain.DiskStockPolicy](t, f.app, "POST", policies, f.token, input)
	expectCode(t, receivingRequest(t, f.app, "POST", policies, f.token, uuid.NewString(), input), 409, response.CodeResourceConflict)
	expectCode(t, receivingRequest(t, f.app, "POST", policies, f.approver, uuid.NewString(), input), 403, response.CodePermissionDenied)
	checkStock := func(available, debt, short int64) {
		t.Helper()
		all := receivingOK[response.PageData[domain.DiskStockBalance]](t, f.app, "GET", policies, f.token, nil)
		if len(all.Items) != 1 {
			t.Fatalf("missing stock policy: %+v", all)
		}
		row := all.Items[0]
		if row.Available != available || row.Outstanding != debt || row.Shortage != short || row.LocationName == "" {
			t.Fatalf("unexpected stock balance: %+v", row)
		}
		low := receivingOK[response.PageData[domain.DiskStockBalance]](t, f.app, "GET", policies+"?state=low", f.token, nil)
		if (low.Total == 1) != (short > 0) {
			t.Fatalf("unexpected alert count %d", low.Total)
		}
	}
	checkStock(2, 0, 0)
	hold := receivingOK[domain.MountOrder](t, f.app, "POST", "/work-orders", f.token, domain.WorkOrderCommand{Title: "安全库存预占", Tasks: []domain.WorkOrderTaskInput{{Title: "预占硬盘", TaskType: domain.TaskDeviceConfiguration, StageOrder: 1, Sequence: 1, Payload: domain.ConfigurationTaskPayload{Items: []domain.ConfigurationTarget{{DeviceID: device, Parts: []domain.WorkPartChange{{PartID: parts[0].ID, Operation: "install"}}}}}}}})
	hold = f.transition(t, hold, "submit", f.token, domain.WorkOrderCommand{})
	hold = f.transition(t, hold, "approve", f.approver, domain.WorkOrderCommand{})
	checkStock(1, 0, 1)
	f.transition(t, hold, "cancel", f.token, domain.WorkOrderCommand{Reason: "释放试验预占"})
	checkStock(2, 0, 0)
	replace := func(failed, stock uuid.UUID, disposition string) {
		t.Helper()
		change([]domain.WorkPartChange{{PartID: failed, Operation: "remove", Repair: &domain.RepairPlan{Source: "stock", Vendor: "测试厂商", Fault: "硬盘异常", Disposition: disposition, StockPartID: &stock}}, {PartID: stock, Operation: "install"}}, loc)
	}
	replace(parts[2].ID, parts[0].ID, "quarantined")
	checkStock(1, 1, 1)
	const root = "/assets/disk-stocktakes"
	take := receivingOK[domain.Stocktake](t, f.app, "POST", root, f.token, domain.AssetLocation{WarehouseID: f.warehouse.ID})
	if len(take.OpeningDebt.Data()) != 1 || len(take.Snapshot.Data()) != 2 {
		t.Fatalf("opening balance: %+v", take)
	}
	history := receivingOK[response.PageData[domain.StocktakeSummary]](t, f.app, "GET", root, f.token, nil)
	if history.Total != 1 || history.Items[0].ID != take.ID {
		t.Fatal("missing stocktake from warehouse history")
	}

	scoped := receivingOK[domain.Stocktake](t, f.app, "POST", root, f.token, domain.AssetLocation{WarehouseID: f.warehouse.ID, BinID: &other.ID})
	if len(scoped.Snapshot.Data()) != 0 || len(scoped.OpeningDebt.Data()) != 0 {
		t.Fatal("adjacent bin included in count")
	}
	wrongBin := receivingOK[domain.CountScan](t, f.app, "POST", root+"/"+scoped.ID.String()+"/scans", f.token, map[string]string{"label": parts[2].InternalCode})
	if wrongBin.Status != "misplaced" {
		t.Fatal("disk scanned in adjacent bin should require investigation")
	}
	path := root + "/" + take.ID.String()
	scan := func(label string) domain.CountScan {
		return receivingOK[domain.CountScan](t, f.app, "POST", path+"/scans", f.token, map[string]string{"label": label})
	}
	mistake := scan("TEST-MISTAKE")
	receivingOK[domain.CountScan](t, f.app, "POST", path+"/scans/"+mistake.ID.String()+"/discard", f.token, map[string]any{})
	scanned := scan(parts[2].InternalCode)
	if scanned.Status != "present" || scan(parts[2].InternalCode).ID != scanned.ID {
		t.Fatal("quarantined disk scan or duplicate tracking failed")
	}
	policy = receivingOK[domain.DiskStockPolicy](t, f.app, "PUT", policies+"/"+policy.ID.String(), f.token, map[string]any{"expected_version": policy.Version, "minimum": 1})
	checkStock(1, 1, 0)
	replace(parts[3].ID, parts[1].ID, "vendor")
	checkStock(0, 2, 1)
	receivingOK[domain.WarrantyRepair](t, f.app, "POST", "/assets/devices/"+device.String()+"/repairs/"+take.OpeningDebt.Data()[0].ID.String()+"/receive", f.token, map[string]string{"serial": "COUNT-REPLENISH"})
	checkStock(1, 1, 0)
	expectCode(t, receivingRequest(t, f.app, "PUT", policies+"/"+policy.ID.String(), f.token, uuid.NewString(), map[string]any{"expected_version": policy.Version - 1, "minimum": 3}), 409, response.CodeResourceConflict)
	if scan("count-replenish").Status != "present" {
		t.Fatal("new disk not matched")
	}
	result := receivingOK[domain.Stocktake](t, f.app, "POST", path+"/finish", f.token, map[string]any{})
	report := result.Review.Data()
	if result.FinishedAt == nil || len(report.Differences) != 0 || len(report.Movements) != 2 || len(report.Outstanding) != 1 {
		t.Fatalf("unreconciled live movements: %+v", report)
	}
	for _, movement := range report.Movements {
		if movement.OrderID == nil {
			t.Fatal("repair movement missing source work order")
		}
	}
	receivingOK[domain.Stocktake](t, f.app, "POST", path+"/reopen", f.token, map[string]any{"expected_version": result.Version})
	if scan("UNKNOWN-DISK").Status != "unknown" || scan(parts[0].InternalCode).Status != "misplaced" {
		t.Fatal("unexpected scan classification")
	}
	result = receivingOK[domain.Stocktake](t, f.app, "POST", path+"/finish", f.token, map[string]any{})
	expectCode(t, receivingRequest(t, f.app, "POST", path+"/review", f.token, uuid.NewString(), map[string]any{"expected_version": result.Version - 1}), 409, response.CodeResourceConflict)
	expectCode(t, receivingRequest(t, f.app, "POST", path+"/review", f.approver, uuid.NewString(), map[string]any{"expected_version": result.Version}), 403, response.CodePermissionDenied)
	result = receivingOK[domain.Stocktake](t, f.app, "POST", path+"/review", f.token, map[string]any{"expected_version": result.Version})
	if len(result.Review.Data().Differences) != 2 || result.ReviewedBy == nil {
		t.Fatal("missing reviewed differences")
	}
	correction := domain.WorkOrderCommand{StocktakeID: &take.ID}
	order := receivingOK[domain.MountOrder](t, f.app, "POST", "/work-orders", f.token, correction)
	if order.StocktakeID == nil || *order.StocktakeID != take.ID || order.State != "draft" {
		t.Fatal("unlinked correction")
	}
	expectCode(t, receivingRequest(t, f.app, "POST", "/work-orders", f.token, uuid.NewString(), correction), 409, response.CodeResourceConflict)

	prepare := func(sheet domain.Stocktake, decision string, partIndex int) domain.MountOrder {
		t.Helper()
		path := root + "/" + sheet.ID.String()
		sheet = receivingOK[domain.Stocktake](t, f.app, "POST", path+"/finish", f.token, map[string]any{})
		sheet = receivingOK[domain.Stocktake](t, f.app, "POST", path+"/review", f.token, map[string]any{"expected_version": sheet.Version})
		order := receivingOK[domain.MountOrder](t, f.app, "POST", "/work-orders", f.token, domain.WorkOrderCommand{StocktakeID: &sheet.ID})
		order = f.transition(t, order, "submit", f.token, domain.WorkOrderCommand{})
		order = f.transition(t, order, "approve", f.approver, domain.WorkOrderCommand{})
		fact := domain.WorkOrderFactInput{TaskID: order.Tasks[0].ID, SubjectKey: "disk-" + parts[partIndex].ID.String(), Outcome: "completed", Evidence: "复核库位标签及硬盘编码", Payload: map[string]string{"rescan": parts[partIndex].InternalCode, "decision": decision}}
		wrongLabel := fact
		wrongLabel.Payload = map[string]string{"rescan": parts[3].InternalCode, "decision": decision}
		expectCode(t, receivingRequest(t, f.app, "POST", mountPath(order)+"/execution", f.token, uuid.NewString(), domain.WorkOrderCommand{ExpectedVersion: order.Version, Facts: []domain.WorkOrderFactInput{wrongLabel}}), 400, response.CodeParamInvalid)
		order = f.transition(t, order, "execution", f.token, domain.WorkOrderCommand{Facts: []domain.WorkOrderFactInput{fact}})
		return f.transition(t, order, "submit-acceptance", f.token, domain.WorkOrderCommand{})
	}
	newCount := func() domain.Stocktake {
		sheet := receivingOK[domain.Stocktake](t, f.app, "POST", root, f.token, domain.AssetLocation{WarehouseID: f.warehouse.ID, BinID: &other.ID})
		receivingOK[domain.CountScan](t, f.app, "POST", root+"/"+sheet.ID.String()+"/scans", f.token, map[string]string{"label": parts[2].InternalCode})
		return sheet
	}
	stale := prepare(scoped, "transfer", 2)
	physical := prepare(newCount(), "return", 2)
	moves := func() int64 {
		var n int64
		if err := f.container.DB.Model(&domain.PartMovement{}).Where("part_item_id=? AND event_type=?", parts[2].ID, "stocktake_transfer").Count(&n).Error; err != nil {
			t.Fatal(err)
		}
		return n
	}
	f.transition(t, physical, "accept", f.acceptor, domain.WorkOrderCommand{})
	if moves() != 0 {
		t.Fatal("physical return posted an inventory transfer")
	}
	expectCode(t, receivingRequest(t, f.app, "POST", mountPath(stale)+"/accept", f.acceptor, uuid.NewString(), domain.WorkOrderCommand{ExpectedVersion: stale.Version}), 409, response.CodeResourceConflict)
	transfer := prepare(newCount(), "transfer", 2)
	key := uuid.NewString()
	for range 2 {
		expectCode(t, receivingRequest(t, f.app, "POST", mountPath(transfer)+"/accept", f.acceptor, key, domain.WorkOrderCommand{ExpectedVersion: transfer.Version}), 200, response.CodeSuccess)
	}
	final := newCount()
	final = receivingOK[domain.Stocktake](t, f.app, "POST", root+"/"+final.ID.String()+"/finish", f.token, map[string]any{})
	if moves() != 1 || len(final.Review.Data().Differences) != 0 || len(final.Snapshot.Data()) != 1 || final.Snapshot.Data()[0].Kind != "quarantined" {
		t.Fatalf("invalid corrected placement or movement: %+v", final)
	}

	// A quarantined disk moved into the adjacent bin cannot cover its shortage.
	adjacent := *loc
	adjacent.BinID = &other.ID
	receivingOK[domain.DiskStockPolicy](t, f.app, "POST", policies, f.token, map[string]any{"model_id": revision.ModelID, "location": adjacent, "minimum": 1})
	alerts := receivingOK[response.PageData[domain.DiskStockBalance]](t, f.app, "GET", policies+"?state=low", f.token, nil)
	if len(alerts.Items) != 1 || alerts.Items[0].ID == policy.ID || alerts.Items[0].Available != 0 || alerts.Items[0].Outstanding != 0 {
		t.Fatalf("unexpected adjacent bin alert: %+v", alerts)
	}
	change([]domain.WorkPartChange{{PartID: parts[0].ID, Operation: "remove"}}, loc)
	during := newCount()
	receivingOK[domain.CountScan](t, f.app, "POST", root+"/"+during.ID.String()+"/scans", f.token, map[string]string{"label": parts[0].InternalCode})
	pending := prepare(during, "transfer", 0)
	change([]domain.WorkPartChange{{PartID: parts[0].ID, Operation: "install"}}, nil)
	expectCode(t, receivingRequest(t, f.app, "POST", mountPath(pending)+"/accept", f.acceptor, uuid.NewString(), domain.WorkOrderCommand{ExpectedVersion: pending.Version}), 409, response.CodeResourceConflict)
	var place domain.PartPlacement
	if err := f.container.DB.Where("part_item_id=?", parts[0].ID).First(&place).Error; err != nil {
		t.Fatal(err)
	}
	if place.Kind != "installed" || place.CustodyLocationID != nil {
		t.Fatal("stocktake overwrote installed disk")
	}
}
