package bootstrap

import (
	"bytes"
	"io"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/google/uuid"
	"gorm.io/datatypes"
	"gorm.io/gorm"

	"infranexus/internal/core/response"
	"infranexus/internal/domain"
)

func TestProcurementMigrationPreservesOpenOrderAndAllowsReceiving(t *testing.T) {
	var order domain.ArrivalOrder
	var line domain.ArrivalLine
	container, app, _ := setupTestAppWithMigrationFixture(t, true, func(db *gorm.DB) {
		migrateTestDatabaseThrough(t, db, migrationSupplierDeviceModels)
		actor := domain.User{ID: uuid.New(), Username: "legacy-buyer", Password: "test-only"}
		supplier := domain.Company{ID: uuid.New(), Type: domain.CompanyBoth, Name: "Legacy supplier", Status: 1, Version: 1}
		physical := datatypes.NewJSONType(domain.DevicePhysicalSpec{
			MountingType: "rack", HeightU: new(2), Spec: domain.AssetSpec{SchemaVersion: 1},
		})
		model := domain.CatalogModel{ID: uuid.New(), ManufacturerID: supplier.ID, ModelName: "LEGACY-SRV", Name: "Legacy server",
			NormalizedKey: "legacy-srv", Status: 1, Category: "server", PhysicalSpec: &physical}
		openedAt := time.Now().UTC().Truncate(time.Second)
		revision := domain.CatalogRevision{ID: uuid.New(), ModelID: model.ID, Name: "Base", Status: 1,
			RevisionNo: 1, State: "published", PublishedAt: &openedAt, PublishedBy: &actor.ID,
			Spec: datatypes.NewJSONType(domain.AssetSpec{SchemaVersion: 1})}
		for _, record := range []any{&actor, &supplier, &model, &revision} {
			insert := db
			if record == &model {
				// The legacy device model table predates the v38 Brocade panel.
				insert = db.Omit("BrocadeModel")
			} else if record == &revision {
				insert = db.Omit("PortTemplates") // Added in v40.
			}
			if err := insert.Create(record).Error; err != nil {
				t.Fatalf("create legacy %T: %v", record, err)
			}
		}
		order = domain.ArrivalOrder{ID: uuid.New(), Number: "LEGACY-ORDER-01", Name: "Legacy open order",
			SupplierID: supplier.ID, CreatedBy: actor.ID, State: "draft"}
		line = domain.ArrivalLine{ID: uuid.New(), PurchaseBatchID: order.ID, LineNo: 1,
			DeviceModelRevisionID: revision.ID, PlannedQuantity: 1}
		for _, record := range []any{&order, &line} {
			if err := db.Create(record).Error; err != nil {
				t.Fatalf("create legacy %T: %v", record, err)
			}
		}
		if err := db.Model(&order).Updates(map[string]any{"state": "open", "opened_at": openedAt}).Error; err != nil {
			t.Fatal(err)
		}
		// Replayed historical AutoMigrate calls use today's Go models. Remove the
		// newer columns to match a database actually created before procurement.
		if err := db.Exec(`
ALTER TABLE ast_purchase_batch DROP COLUMN IF EXISTS contract_no,
 DROP COLUMN IF EXISTS submitted_contract_id, DROP COLUMN IF EXISTS submitted_by;
ALTER TABLE ast_purchase_line DROP COLUMN IF EXISTS unit_price_cents,
 DROP COLUMN IF EXISTS warranty_months, DROP COLUMN IF EXISTS warranty_start_date,
 DROP COLUMN IF EXISTS warranty_end_date, DROP COLUMN IF EXISTS warranty_provider;
ALTER TABLE ast_device DROP COLUMN IF EXISTS acquisition_cents,
 DROP COLUMN IF EXISTS warranty_months, DROP COLUMN IF EXISTS warranty_start_date,
 DROP COLUMN IF EXISTS warranty_end_date, DROP COLUMN IF EXISTS warranty_provider;
`).Error; err != nil {
			t.Fatal(err)
		}
	})
	token := adminToken(t, app)
	orderPath := "/arrival-orders/" + order.ID.String()
	upgraded := receivingOK[domain.ArrivalOrder](t, app, "GET", orderPath, token, nil)
	if upgraded.Number != order.Number || upgraded.State != "open" || upgraded.ContractNo != nil || upgraded.SubmittedContractID != nil {
		t.Fatalf("legacy order changed on upgrade: %+v", upgraded)
	}
	pricing := receivingOK[struct {
		Total    *int64 `json:"total_cents"`
		Unpriced int    `json:"unpriced_lines"`
	}](t, app, "GET", orderPath+"/pricing", token, nil)
	if pricing.Total != nil || pricing.Unpriced != 1 {
		t.Fatalf("legacy pricing should remain unknown: %+v", pricing)
	}
	center := createTestLocation(t, app, token, "datacenter", "Legacy receiving center", nil,
		map[string]any{"address": "test", "contact": map[string]any{"name": "test"}})
	warehouse := managedCreate[domain.Warehouse](t, app, token, "/api/v1/locations/warehouses",
		map[string]any{"name": "Legacy receiving warehouse", "datacenter_id": center.UID})
	f := receivingFixture{app: app, token: token, order: upgraded, line: line, warehouse: warehouse}
	receipt, item := f.draft(t, "LEGACY-SERVER-01")
	result := receivingOK[domain.ReceiptResult](t, app, "POST", "/receipts/"+receipt.ID.String()+"/complete", token,
		map[string]any{"expected_version": receipt.Version})
	if result.AcceptedDeviceCount != 1 {
		t.Fatalf("legacy receipt failed to create a device: %+v", result)
	}
	var device domain.AssetDevice
	if err := container.DB.First(&device, "source_receipt_item_id = ?", item.ID).Error; err != nil {
		t.Fatal(err)
	}
	if device.AcquisitionCents != nil {
		t.Fatalf("legacy device should have unknown acquisition cost: %+v", device.AcquisitionCents)
	}
	completed := receivingOK[domain.ArrivalOrder](t, app, "GET", orderPath, token, nil)
	if completed.State != "completed" {
		t.Fatalf("fully received legacy order has state %q", completed.State)
	}
}

func TestProcurementSubmissionCostAndDisclosure(t *testing.T) {
	f := newReceivingFixture(t, 3)
	orderPath := "/arrival-orders/" + f.order.ID.String()
	contractPath := orderPath + "/contracts/" + f.order.SubmittedContractID.String() + "/content"
	var role domain.Role
	if err := f.container.DB.First(&role, "code=?", domain.OrderAdminRoleCode).Error; err != nil {
		t.Fatal(err)
	}
	createLocalUser(t, f.app, f.token, "procurement-manager", map[string]any{"role_ids": []uuid.UUID{role.ID}})
	manager := tokenFor(t, f.app, "procurement-manager", "Str0ng!pass")
	type pricing struct {
		Total    *int64 `json:"total_cents"`
		Unpriced int    `json:"unpriced_lines"`
	}
	p := receivingOK[pricing](t, f.app, "GET", orderPath+"/pricing", manager, nil)
	if p.Total == nil || *p.Total != 370368 || p.Unpriced != 0 {
		t.Fatalf("pricing: %+v", p)
	}

	draft := receivingOK[domain.ArrivalOrder](t, f.app, "POST", "/arrival-orders", manager, map[string]any{"name": "contract price atomicity", "supplier_id": f.order.SupplierID})
	path := "/arrival-orders/" + draft.ID.String()
	type lineResult struct {
		Line    domain.ArrivalLine `json:"line"`
		Version int64              `json:"order_version"`
	}
	add := func(version int64) lineResult {
		return receivingOK[lineResult](t, f.app, "POST", path+"/lines", manager, map[string]any{"expected_version": version, "planned_quantity": 1, "configuration_source": "model", "device_model_revision_id": f.deviceRev, "warranty": map[string]any{"months": 36, "provider": "Warranty service", "contract_no": "CT-WARRANTY-36", "sla": "4h"}})
	}
	a := add(draft.Version)
	b := add(a.Version)
	version := uploadTestContract(t, f.app, manager, draft.ID, b.Version, domain.WarrantyTerms{Months: 30, Provider: "原始服务"})
	other := managedCreate[domain.Company](t, f.app, f.token, "/api/v1/vendor-management/companies", map[string]any{"name": "Second supplier", "type": 3})
	expectCode(t, receivingRequest(t, f.app, "PUT", path, manager, "", map[string]any{
		"expected_version": version,
		"data":             map[string]any{"supplier_id": other.ID, "name": draft.Name},
	}), 409, response.CodeResourceConflict)
	entry := func(id uuid.UUID, price any) map[string]any {
		return map[string]any{"line_id": id, "unit_price_cents": price}
	}
	submit := func(rows ...map[string]any) map[string]any {
		return map[string]any{"expected_version": version, "prices": rows}
	}
	for _, rows := range [][]map[string]any{{entry(a.Line.ID, 1)}, {entry(a.Line.ID, 1), entry(a.Line.ID, 2)}, {entry(a.Line.ID, 1), entry(uuid.New(), 2)}, {entry(a.Line.ID, 1), entry(b.Line.ID, nil)}, {entry(a.Line.ID, -1), entry(b.Line.ID, 0)}} {
		expectCode(t, receivingRequest(t, f.app, "POST", path+"/submit", manager, uuid.NewString(), submit(rows...)), 400, response.CodeParamInvalid)
	}
	expectCode(t, receivingRequest(t, f.app, "POST", path+"/open", manager, uuid.NewString(), map[string]any{"expected_version": version}), 400, response.CodeParamInvalid)
	p = receivingOK[pricing](t, f.app, "GET", path+"/pricing", manager, nil)
	if p.Unpriced != 2 || p.Total != nil {
		t.Fatalf("failed command leaked partial prices: %+v", p)
	}
	body := submit(entry(a.Line.ID, 0), entry(b.Line.ID, 789))
	key := uuid.NewString()
	first := receivingRequest(t, f.app, "POST", path+"/submit", manager, key, body)
	expectCode(t, first, 200, response.CodeSuccess)
	opened := decode[domain.ArrivalOrder](t, first.Data)
	replay := receivingRequest(t, f.app, "POST", path+"/submit", manager, key, body)
	expectCode(t, replay, 200, response.CodeSuccess)
	if decode[domain.ArrivalOrder](t, replay.Data).Version != opened.Version {
		t.Fatal("replayed submission changed order")
	}
	body["expected_version"] = opened.Version
	expectCode(t, receivingRequest(t, f.app, "POST", path+"/open", f.token, uuid.NewString(), body), 409, response.CodeResourceConflict)
	expectCode(t, receivingRequest(t, f.app, "DELETE", path+"/lines/"+a.Line.ID.String()+"?expected_version=1", f.token, "", nil), 409, response.CodeResourceConflict)
	if err := f.container.DB.Model(&domain.ArrivalLine{}).Where("id=?", a.Line.ID).UpdateColumn("unit_price_cents", 1).Error; err == nil {
		t.Fatal("database permitted repricing submitted order")
	}
	original := opened.SubmittedContractID
	uploadTestContract(t, f.app, manager, draft.ID, opened.Version, domain.WarrantyTerms{Months: 36, Provider: "Warranty service", SLA: "4h"})
	files := receivingOK[domain.AssetRows[domain.OrderContract]](t, f.app, "GET", path+"/contracts", manager, nil)
	if files.Total != 2 || files.Items[0].Kind != "supplement" {
		t.Fatalf("unexpected contract versions: %+v", files)
	}
	current := receivingOK[domain.ArrivalOrder](t, f.app, "GET", path, manager, nil)
	if original == nil || current.SubmittedContractID == nil || *original != *current.SubmittedContractID {
		t.Fatal("supplement replaced signed original")
	}
	// Complete the zero-price line to verify that zero survives the full chain.
	f.order = opened
	f.line = a.Line
	rec, _ := f.draft(t, "WARRANTY-SNAPSHOT")
	receivingOK[domain.ReceiptResult](t, f.app, "POST", "/receipts/"+rec.ID.String()+"/complete", f.token, map[string]any{"expected_version": rec.Version})
	var device domain.AssetDevice
	if err := f.container.DB.First(&device, "serial_number=?", "WARRANTY-SNAPSHOT").Error; err != nil {
		t.Fatal(err)
	}
	if device.Warranty.Months != 36 || device.Warranty.StartDate == nil || device.Warranty.EndDate == nil || device.Warranty.Provider != "Warranty service" || device.Warranty.ContractNo != "CT-"+draft.ID.String() || device.Warranty.SLA != "4h" {
		t.Fatalf("missing warranty snapshot: %+v", device.Warranty)
	}
	// Post-receipt supplements recalculate relative periods from receipt, not upload.
	current = receivingOK[domain.ArrivalOrder](t, f.app, "GET", path, manager, nil)
	uploadTestContract(t, f.app, manager, draft.ID, current.Version, domain.WarrantyTerms{Months: 18, Provider: "补充协议"})
	detail := receivingOK[struct {
		domain.AssetDevice
		Contracts []domain.DeviceContract `json:"contracts"`
	}](t, f.app, "GET", "/assets/devices/"+device.ID.String(), manager, nil)
	if len(detail.Contracts) != 3 || !detail.Contracts[0].Current || detail.Contracts[0].Revision != 3 || detail.Contracts[0].Warranty.Months != 18 || detail.Warranty.Months != 18 || *detail.Warranty.StartDate != *device.Warranty.StartDate {
		t.Fatalf("supplement failed to update device: %+v", detail)
	}
	if detail.Contracts[1].Current || detail.Contracts[2].Current {
		t.Fatal("multiple current contracts")
	}
	ledger := receivingOK[domain.AssetRows[struct {
		domain.DeviceLedgerInfo
		Price *int64 `json:"purchase_price_cents"`
	}]](t, f.app, "GET", "/assets/devices?include_cost=true&receipt_number="+rec.Number, manager, nil)
	if len(ledger.Items) != 1 {
		t.Fatalf("unexpected ledger: %+v", ledger)
	}
	row := ledger.Items[0]
	if row.Price == nil || *row.Price != 0 || row.ReceiptID != rec.ID || row.PurchaseBatchID == nil || *row.PurchaseBatchID != opened.ID || row.OrderNumber != opened.Number || row.LocationPath != f.warehouse.Name || row.ModelName == "" || len(row.Hardware) != 1 || row.Hardware[0].Quantity != 16 {
		t.Fatalf("incomplete device ledger: %+v", row)
	}
	assetPath := "/assets/devices/" + device.ID.String()
	units := receivingOK[domain.AssetRows[struct {
		Part domain.AssetPart `json:"part"`
	}]](t, f.app, "GET", assetPath+"/current-configuration/items?page_size=100", f.token, nil)
	if len(units.Items) != 16 || units.Items[0].Part.PartModelRevisionID != row.Hardware[0].RevisionID {
		t.Fatalf("incorrect installed units: %+v", units)
	}
	cost := receivingOK[struct {
		Cents *int64 `json:"acquisition_cents"`
	}](t, f.app, "GET", assetPath+"/acquisition-cost", manager, nil)
	if cost.Cents == nil || *cost.Cents != 0 {
		t.Fatalf("zero asset cost lost: %+v", cost)
	}
	// Close with one undelivered line. The original 3-device order is still open.
	current = receivingOK[domain.ArrivalOrder](t, f.app, "GET", path, manager, nil)
	receivingOK[domain.ArrivalOrder](t, f.app, "POST", path+"/close", manager, map[string]any{"expected_version": current.Version, "reason": "partial delivery"})
	report := receivingOK[domain.AssetRows[domain.SupplierSpend]](t, f.app, "GET", "/reports/supplier-procurement?supplier_id="+f.order.SupplierID.String(), manager, nil)
	if report.Total != 1 || report.Items[0].OrderedCents != "371157" || report.Items[0].ClosedCents != "789" || report.Items[0].PendingCents != "370368" {
		t.Fatalf("wrong supplier totals: %+v", report)
	}

	// Explicit API grants to an ordinary role must not disclose protected data.
	readerRole := managedCreate[domain.Role](t, f.app, f.token, "/api/v1/roles", map[string]any{"code": "order-reader", "name": "订单读者"})
	codes := []string{}
	for _, route := range domain.ReceivingRoutes() {
		codes = append(codes, domain.APIPermissionCode(route.Method, "/api/v1"+route.Path))
	}
	expectCode(t, assignRolePermissions(t, f.app, f.token, readerRole.ID, permissionIDs(t, f.container, codes...)), 200, response.CodeSuccess)
	createLocalUser(t, f.app, f.token, "order-reader", map[string]any{"role_ids": []uuid.UUID{readerRole.ID}})
	reader := tokenFor(t, f.app, "order-reader", "Str0ng!pass")
	for _, endpoint := range []string{"/assets/devices?include_cost=true", path + "/pricing", path + "/contracts", contractPath, assetPath + "/acquisition-cost", "/reports/supplier-procurement"} {
		expectCode(t, receivingRequest(t, f.app, "GET", endpoint, reader, "", nil), 403, response.CodePermissionDenied)
	}
	for _, endpoint := range []string{"/assets/devices", path, path + "/lines", path + "/history", assetPath} {
		res := receivingRequest(t, f.app, "GET", endpoint, reader, "", nil)
		expectCode(t, res, 200, response.CodeSuccess)
		for _, field := range []string{"price_cents", "acquisition_cents", "total_cents", "contract.pdf"} {
			if bytes.Contains(res.Data, []byte(field)) {
				t.Fatalf("sensitive field %q in %s", field, endpoint)
			}
		}
	}
	req := httptest.NewRequest("GET", "/api/v1"+contractPath, nil)
	req.Header.Set("Authorization", manager)
	res, err := f.app.Test(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	pdf, err := io.ReadAll(res.Body)
	if err != nil || res.StatusCode != 200 || !bytes.HasPrefix(pdf, []byte("%PDF-")) {
		t.Fatalf("authorized download: %d %v", res.StatusCode, err)
	}
}
