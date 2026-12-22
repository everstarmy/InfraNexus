package bootstrap

import (
	"bytes"
	"encoding/json/jsontext"
	json "encoding/json/v2"
	"image"
	"image/color"
	"image/png"
	"io"
	"mime/multipart"
	"net/http/httptest"
	"strconv"
	"sync"
	"testing"
	"time"

	"github.com/gofiber/fiber/v3"
	"github.com/google/uuid"
	"gorm.io/datatypes"
	"gorm.io/gorm"

	"infranexus/internal/core/response"
	"infranexus/internal/domain"
)

func receivingRequest(t *testing.T, app *fiber.App, method, path, token, key string, input any) apiResult {
	t.Helper()
	body, e := json.Marshal(input)
	if e != nil {
		t.Fatal(e)
	}
	req := httptest.NewRequest(method, "/api/v1"+path, bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", token)
	req.Header.Set("Idempotency-Key", key)
	req.Header.Set("X-Request-Id", "receiving-test-request")
	res, e := app.Test(req, fiber.TestConfig{Timeout: 60 * time.Second})
	if e != nil {
		t.Fatal(e)
	}
	defer res.Body.Close()
	var env response.Envelope[jsontext.Value]
	raw, e := io.ReadAll(res.Body)
	if e != nil {
		t.Fatal(e)
	}
	if e = json.Unmarshal(raw, &env); e != nil {
		t.Fatalf("%s %s: %v %s", method, path, e, raw)
	}
	return apiResult{Status: res.StatusCode, Code: env.Code, Message: env.Message, Data: env.Data}
}
func receivingOK[T any](t *testing.T, app *fiber.App, method, path, token string, input any) T {
	t.Helper()
	res := receivingRequest(t, app, method, path, token, uuid.NewString(), input)
	if res.Status != 200 {
		t.Fatalf("%s %s: %d %s %s", method, path, res.Status, res.Message, res.Data)
	}
	return decode[T](t, res.Data)
}

func testPrices(version int64, lines ...uuid.UUID) map[string]any {
	prices := make([]map[string]any, 0, len(lines))
	for _, line := range lines {
		prices = append(prices, map[string]any{"line_id": line, "unit_price_cents": 123456})
	}
	return map[string]any{"expected_version": version, "prices": prices}
}

func uploadTestContract(t *testing.T, app *fiber.App, token string, order uuid.UUID, version int64, period ...domain.WarrantyTerms) int64 {
	t.Helper()
	var body bytes.Buffer
	w := multipart.NewWriter(&body)
	terms := domain.WarrantyTerms{Months: 12}
	if len(period) > 0 {
		terms = period[0]
	}
	rawTerms, err := json.Marshal(terms)
	if err != nil {
		t.Fatal(err)
	}
	if err = w.WriteField("warranty", string(rawTerms)); err != nil {
		t.Fatal(err)
	}
	for k, v := range map[string]string{"expected_version": strconv.FormatInt(version, 10), "contract_no": "CT-" + order.String()} {
		if err := w.WriteField(k, v); err != nil {
			t.Fatal(err)
		}
	}
	f, err := w.CreateFormFile("file", "contract.pdf")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = io.WriteString(f, "%PDF-1.7\n%%EOF"); err != nil {
		t.Fatal(err)
	}
	if err = w.Close(); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest("POST", "/api/v1/arrival-orders/"+order.String()+"/contracts", &body)
	req.Header.Set("Authorization", token)
	req.Header.Set("Idempotency-Key", uuid.NewString())
	req.Header.Set("Content-Type", w.FormDataContentType())
	res, err := app.Test(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(res.Body)
	if err != nil || res.StatusCode != 200 {
		t.Fatalf("contract upload: status=%d err=%v body=%s", res.StatusCode, err, raw)
	}
	var out response.Envelope[struct {
		OrderVersion int64 `json:"order_version"`
	}]
	if err = json.Unmarshal(raw, &out); err != nil {
		t.Fatal(err)
	}
	return out.Data.OrderVersion
}

type receivingFixture struct {
	container          *AppContainer
	app                *fiber.App
	token              string
	partRev, deviceRev uuid.UUID
	order              domain.ArrivalOrder
	line               domain.ArrivalLine
	lines              []domain.ArrivalLine
	warehouse          domain.Warehouse
}

func newReceivingFixture(t *testing.T, quantity int, moreQuantities ...int) receivingFixture {
	t.Helper()
	return receivingFixtureForKind(t, "memory", quantity, moreQuantities...)
}
func receivingFixtureForKind(t *testing.T, kind string, quantity int, moreQuantities ...int) receivingFixture {
	t.Helper()
	return receivingFixtureWithPorts(t, kind, nil, quantity, moreQuantities...)
}
func receivingFixtureWithPorts(t *testing.T, kind string, devicePorts []domain.PortTemplate, quantity int, moreQuantities ...int) receivingFixture {
	t.Helper()
	container, app, _ := setupTestApp(t)
	token := adminToken(t, app)
	company := managedCreate[domain.Company](t, app, token, "/api/v1/vendor-management/companies", map[string]any{"name": "Receiving manufacturer", "type": 3})
	center := createTestLocation(t, app, token, "datacenter", "Receiving center", nil, map[string]any{"address": "test", "contact": map[string]any{"name": "test"}})
	warehouse := managedCreate[domain.Warehouse](t, app, token, "/api/v1/locations/warehouses", map[string]any{"name": "Receiving warehouse", "datacenter_id": center.UID})
	name, number := "32GB memory", "MEM32"
	spec := map[string]any{"schema_version": 1, "capacity_bytes": 34359738368, "memory_generation": "DDR5", "speed_mt_s": 4800}
	deviceInput := map[string]any{"manufacturer_id": company.ID, "model_name": "ServerA", "name": "Server A", "category": "server"}
	var partPorts []domain.PortTemplate
	if kind == "hba" || kind == "nic" || kind == "controller" {
		name, number = "Dual FC", "HBA2"
		spec = map[string]any{"schema_version": 1, "port_count": 2}
		for _, n := range []string{"0", "1"} {
			partPorts = append(partPorts, domain.PortTemplate{Name: "FC" + n, Protocol: "FC", Connector: "SFP", SpeedMbps: 32000, Channels: []domain.PortChannel{{Number: n}}})
		}
		if kind == "nic" {
			name, number = "Dual Ethernet", "NIC2"
			for i := range partPorts {
				partPorts[i].Protocol = "Ethernet"
				partPorts[i].SpeedMbps = 25000
				partPorts[i].Name = "ETH" + partPorts[i].Channels[0].Number
			}
		}
		if kind == "controller" {
			name, number = "Storage controller", "CTRL2"
			spec = map[string]any{"schema_version": 1, "interface": "FC"}
			deviceInput["category"] = "storage"
		}
		devicePorts = []domain.PortTemplate{{Name: "MGMT", Protocol: "Ethernet", Connector: "RJ45", SpeedMbps: 1000, Channels: []domain.PortChannel{{Number: "0"}}}}
	}
	if kind == "optical_module" {
		name, number = "32G SWL", "SFP32"
		spec = map[string]any{"schema_version": 1, "speed_mbps": 32000, "protocol": "FC"}
		deviceInput = map[string]any{"manufacturer_id": company.ID, "model_name": "SNS3664", "name": "OceanStor SNS3664", "category": "fc_switch", "brocade_model": "g620"}
	}
	if kind == "disk" {
		name, number = "SAS SSD", "DISK-SAS"
		spec = map[string]any{"schema_version": 1, "capacity_bytes": 34359738368, "interface": "SAS", "media_type": "SSD"}
	}
	part := receivingOK[domain.CatalogModel](t, app, "POST", "/model-management/component-models", token, map[string]any{"manufacturer_id": company.ID, "part_no": number, "name": name, "kind": kind})
	partPath := "/model-management/component-models/" + part.ID.String() + "/revisions"
	pr := receivingOK[domain.CatalogRevision](t, app, "POST", partPath, token, map[string]any{})
	pr = receivingOK[domain.CatalogRevision](t, app, "PUT", partPath+"/"+pr.ID.String(), token, map[string]any{"expected_version": pr.Version, "data": map[string]any{"tracking_mode": "individual", "unit": "piece", "spec": spec, "port_templates": partPorts}})
	pr = receivingOK[domain.CatalogRevision](t, app, "POST", partPath+"/"+pr.ID.String()+"/publish", token, map[string]any{"expected_version": pr.Version})
	device := receivingOK[domain.CatalogModel](t, app, "POST", "/model-management/device-models", token, deviceInput)
	deviceRoot := "/model-management/device-models/" + device.ID.String()
	receivingOK[[]domain.SupplierDeviceModel](t, app, "POST", deviceRoot+"/suppliers", token, map[string]any{"supplier_ids": []uuid.UUID{company.ID}})
	receivingOK[domain.CatalogModel](t, app, "PUT", deviceRoot+"/physical-spec", token, map[string]any{"expected_version": device.Version, "data": map[string]any{"mounting_type": "rack", "height_u": 2, "rated_power_w": 800, "spec": map[string]any{"schema_version": 1}}})
	receivingOK[domain.ModelCompatibility](t, app, "POST", deviceRoot+"/compatibilities", token, map[string]any{"part_model_revision_id": pr.ID, "evidence_note": "verified manufacturer list"})
	devicePath := deviceRoot + "/revisions"
	dr := receivingOK[domain.CatalogRevision](t, app, "POST", devicePath, token, map[string]any{})
	dr = receivingOK[domain.CatalogRevision](t, app, "PUT", devicePath+"/"+dr.ID.String(), token, map[string]any{"expected_version": dr.Version, "data": map[string]any{"port_templates": devicePorts, "standard_components": []any{map[string]any{"part_model_revision_id": pr.ID, "quantity": 16, "required": true}}}})
	dr = receivingOK[domain.CatalogRevision](t, app, "POST", devicePath+"/"+dr.ID.String()+"/publish", token, map[string]any{"expected_version": dr.Version})
	order := receivingOK[domain.ArrivalOrder](t, app, "POST", "/arrival-orders", token, map[string]any{"name": "Receiving order", "supplier_id": company.ID, "expected_arrival_date": "2026-11-14"})
	lineIDs := make([]uuid.UUID, 0, 1+len(moreQuantities))
	lines := make([]domain.ArrivalLine, 0, 1+len(moreQuantities))
	for _, quantity := range append([]int{quantity}, moreQuantities...) {
		created := receivingOK[struct {
			Line         domain.ArrivalLine `json:"line"`
			OrderVersion int64              `json:"order_version"`
		}](t, app, "POST", "/arrival-orders/"+order.ID.String()+"/lines", token, map[string]any{"expected_version": order.Version, "device_model_revision_id": dr.ID, "planned_quantity": quantity, "configuration_source": "model"})
		lines = append(lines, created.Line)
		lineIDs = append(lineIDs, created.Line.ID)
		order.Version = created.OrderVersion
	}
	version := uploadTestContract(t, app, token, order.ID, order.Version)
	order = receivingOK[domain.ArrivalOrder](t, app, "POST", "/arrival-orders/"+order.ID.String()+"/submit", token, testPrices(version, lineIDs...))
	if order.ExpectedArrivalDate == nil || *order.ExpectedArrivalDate != "2026-11-14" {
		t.Fatalf("arrival date did not round trip: %v", order.ExpectedArrivalDate)
	}
	return receivingFixture{container: container, app: app, token: token, partRev: pr.ID, deviceRev: dr.ID, order: order, line: lines[0], lines: lines, warehouse: warehouse}
}
func (f receivingFixture) draft(t *testing.T, sn string) (domain.Receipt, domain.ReceiptItem) {
	t.Helper()
	rec := receivingOK[domain.Receipt](t, f.app, "POST", "/receipts", f.token, map[string]any{"purchase_batch_id": f.order.ID})
	return f.addDraftItem(t, rec, sn)
}
func (f receivingFixture) addDraftItem(t *testing.T, rec domain.Receipt, sn string) (domain.Receipt, domain.ReceiptItem) {
	t.Helper()
	created := receivingOK[struct {
		Item           domain.ReceiptItem `json:"item"`
		ReceiptVersion int64              `json:"receipt_version"`
	}](t, f.app, "POST", "/receipts/"+rec.ID.String()+"/items", f.token, map[string]any{"expected_version": rec.Version, "purchase_line_id": f.line.ID, "serial_number": sn, "configuration_source": "order"})
	item := created.Item
	rec.Version = created.ReceiptVersion
	raw := f.uploadPhoto(t, "/receipts/"+rec.ID.String()+"/items/"+item.ID.String()+"/photos", rec.Version)
	var uploaded response.Envelope[struct {
		ReceiptVersion int64 `json:"receipt_version"`
	}]
	if e := json.Unmarshal(raw, &uploaded); e != nil {
		t.Fatalf("upload: %v %s", e, raw)
	}
	rec.Version = uploaded.Data.ReceiptVersion
	updated := receivingOK[struct {
		Item           domain.ReceiptItem `json:"item"`
		ReceiptVersion int64              `json:"receipt_version"`
	}](t, f.app, "PUT", "/receipts/"+rec.ID.String()+"/items/"+item.ID.String(), f.token, map[string]any{"expected_version": rec.Version, "data": map[string]any{"serial_number": sn, "location": map[string]any{"warehouse_id": f.warehouse.ID}, "inspection_result": "pass", "inspected_at": time.Now().Add(-time.Minute).UTC(), "configuration_confirmed": true}})
	rec.Version = updated.ReceiptVersion
	return rec, updated.Item
}
func TestReceivingAtomicAcceptanceAndImmutableBaseline(t *testing.T) {
	f := newReceivingFixture(t, 2)
	rec, item := f.draft(t, "SERVER-001")
	items := receivingOK[response.PageData[struct {
		domain.ReceiptItem
		Location *domain.AssetLocation `json:"location"`
	}]](t, f.app, "GET", "/receipts/"+rec.ID.String()+"/items", f.token, nil)
	if len(items.Items) != 1 || items.Items[0].ID != item.ID || items.Items[0].CustodyLocationID == nil {
		t.Fatalf("saved receipt item has no custody reference: %+v", items)
	}
	if location := items.Items[0].Location; location == nil || location.WarehouseID != f.warehouse.ID || location.WarehouseName != f.warehouse.Name || location.BinID != nil {
		t.Fatalf("receipt item list cannot restore the saved warehouse: %+v", location)
	}
	preview := receivingOK[domain.ReceiptPreview](t, f.app, "POST", "/receipts/"+rec.ID.String()+"/preview", f.token, map[string]any{"expected_version": rec.Version})
	if !preview.CanComplete || len(preview.Warnings) != 16 {
		t.Fatalf("unexpected preview: %+v", preview)
	}
	key := uuid.NewString()
	path := "/receipts/" + rec.ID.String() + "/complete"
	body := map[string]any{"expected_version": rec.Version}
	res := receivingRequest(t, f.app, "POST", path, f.token, key, body)
	expectCode(t, res, 200, response.CodeSuccess)
	result := decode[domain.ReceiptResult](t, res.Data)
	if result.AcceptedDeviceCount != 1 || result.CreatedPartCount != 16 {
		t.Fatalf("unexpected result %+v", result)
	}
	replay := receivingRequest(t, f.app, "POST", path, f.token, key, body)
	expectCode(t, replay, 200, response.CodeSuccess)
	if decode[domain.ReceiptResult](t, replay.Data) != result {
		t.Fatal("idempotent result changed")
	}
	expectCode(t, receivingRequest(t, f.app, "POST", path, f.token, key, map[string]any{"expected_version": 99}), 409, response.CodeResourceConflict)
	expectCode(t, receivingRequest(t, f.app, "POST", path, f.token, uuid.NewString(), body), 409, response.CodeResourceConflict)
	var devices []domain.AssetDevice
	if e := f.container.DB.Find(&devices).Error; e != nil || len(devices) != 1 {
		t.Fatalf("devices=%d err=%v", len(devices), e)
	}
	device := devices[0]
	history := receivingOK[response.PageData[domain.AssetAction]](t, f.app, "GET", "/assets/devices/"+device.ID.String()+"/history?page=2&page_size=1", f.token, nil)
	if history.Total != 1 || len(history.Items) != 0 {
		t.Fatalf("device history pagination: %+v", history)
	}
	var parts []domain.AssetPart
	if e := f.container.DB.Find(&parts).Error; e != nil || len(parts) != 16 {
		t.Fatalf("parts=%d err=%v", len(parts), e)
	}
	var original domain.ReceiptBaselineItem
	if e := f.container.DB.First(&original, "part_item_id = ?", parts[0].ID).Error; e != nil {
		t.Fatal(e)
	}
	before, e := json.Marshal(original)
	if e != nil {
		t.Fatal(e)
	}
	receivingOK[domain.AssetPart](t, f.app, "PATCH", "/assets/components/"+parts[0].ID.String()+"/serial-number", f.token, map[string]any{"expected_version": parts[0].Version, "serial_number": "MEM-0001", "reason": "read label"})
	for _, tc := range []struct {
		receiptID uuid.UUID
		status    string
		total     int64
	}{
		{rec.ID, "missing", 15},
		{rec.ID, "present", 1},
		{uuid.New(), "missing", 0},
	} {
		list := "/assets/components?source_receipt_id=" + tc.receiptID.String() + "&serial_status=" + tc.status + "&page_size=1"
		page := receivingOK[response.PageData[domain.AssetPart]](t, f.app, "GET", list, f.token, nil)
		if page.Total != tc.total {
			t.Fatalf("scoped component count for %s: got %d, want %d", tc.status, page.Total, tc.total)
		}
	}

	var unchanged domain.ReceiptBaselineItem
	if e = f.container.DB.First(&unchanged, "id = ?", original.ID).Error; e != nil {
		t.Fatal(e)
	}
	after, e := json.Marshal(unchanged)
	if e != nil {
		t.Fatal(e)
	}
	if !bytes.Equal(before, after) || unchanged.SerialNumberAtReceipt != nil {
		t.Fatal("SN fill changed immutable baseline")
	}
	expectCode(t, receivingRequest(t, f.app, "PATCH", "/assets/components/"+parts[1].ID.String()+"/serial-number", f.token, uuid.NewString(), map[string]any{"expected_version": parts[1].Version, "serial_number": "mem-0001", "reason": "duplicate"}), 409, response.CodeResourceConflict)
	if e = f.container.DB.Model(&domain.ReceiptBaselineItem{}).Where("id = ?", original.ID).Update("original_slot_key", "FAKE").Error; e == nil {
		t.Fatal("database accepted a baseline edit")
	}
	if e = f.container.DB.Model(&domain.CatalogRevision{}).Where("id = ?", f.deviceRev).Update("name", "edited after publishing").Error; e == nil {
		t.Fatal("database accepted published revision edit")
	}
	if e = f.container.DB.Model(&domain.ReceiptItem{}).Where("id = ?", item.ID).Update("serial_number", "ALTERED").Error; e == nil {
		t.Fatal("database accepted completed receipt edit")
	}
	current := receivingOK[struct {
		ComponentCount int64 `json:"component_count"`
	}](t, f.app, "GET", "/assets/devices/"+device.ID.String()+"/current-configuration", f.token, nil)
	if current.ComponentCount != 16 {
		t.Fatal("wrong installed count")
	}
	var line domain.ArrivalLine
	if e = f.container.DB.First(&line, "id = ?", f.line.ID).Error; e != nil || line.AcceptedQuantity != 1 {
		t.Fatalf("line %+v err=%v", line, e)
	}
	var audit domain.AssetAction
	if e = f.container.DB.Where("kind = ?", "receipt_accept").First(&audit).Error; e != nil || audit.RequestID != "receiving-test-request" {
		t.Fatalf("correlation missing: %v %+v", e, audit)
	}
}
func TestReceivingConcurrentRemainingQuantity(t *testing.T) {
	f := newReceivingFixture(t, 1)
	a, _ := f.draft(t, "SERVER-A")
	b, _ := f.draft(t, "SERVER-B")
	var wg sync.WaitGroup
	out := make(chan apiResult, 2)
	for _, rec := range []domain.Receipt{a, b} {
		wg.Go(func() {
			out <- receivingRequest(t, f.app, "POST", "/receipts/"+rec.ID.String()+"/complete", f.token, uuid.NewString(), map[string]any{"expected_version": rec.Version})
		})
	}
	wg.Wait()
	close(out)
	success, conflict := 0, 0
	for r := range out {
		if r.Status == 200 {
			success++
		} else if r.Status == 409 {
			conflict++
		} else {
			t.Fatalf("unexpected %+v", r)
		}
	}
	if success != 1 || conflict != 1 {
		t.Fatalf("success=%d conflict=%d", success, conflict)
	}
	var count int64
	if e := f.container.DB.Model(&domain.AssetDevice{}).Count(&count).Error; e != nil || count != 1 {
		t.Fatalf("asset count=%d err=%v", count, e)
	}
}

func TestReceivingRollbackAndRoleBoundaries(t *testing.T) {
	f := newReceivingFixture(t, 2)
	rec, item := f.draft(t, "ROLLBACK-SN")
	// An error after creating the device must roll back the whole acceptance.
	if e := f.container.DB.Exec(`CREATE FUNCTION reject_test_part() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected failure' USING ERRCODE='23514'; END $$; CREATE TRIGGER reject_test_part BEFORE INSERT ON part_item FOR EACH ROW EXECUTE FUNCTION reject_test_part();`).Error; e != nil {
		t.Fatal(e)
	}
	key := uuid.NewString()
	path := "/receipts/" + rec.ID.String() + "/complete"
	body := map[string]any{"expected_version": rec.Version}
	expectCode(t, receivingRequest(t, f.app, "POST", path, f.token, key, body), 409, response.CodeResourceConflict)
	for _, table := range []string{"ast_device", "part_item", "res_object", "ast_receipt_baseline"} {
		var n int64
		if e := f.container.DB.Table(table).Count(&n).Error; e != nil || n != 0 {
			t.Fatalf("partial write in %s: count=%d err=%v", table, n, e)
		}
	}
	var stored domain.Receipt
	if e := f.container.DB.First(&stored, "id = ?", rec.ID).Error; e != nil || stored.State != "draft" || stored.Version != rec.Version {
		t.Fatalf("draft changed after failure: %v %+v", e, stored)
	}
	if e := f.container.DB.Exec(`DROP TRIGGER reject_test_part ON part_item; DROP FUNCTION reject_test_part();`).Error; e != nil {
		t.Fatal(e)
	}
	expectCode(t, receivingRequest(t, f.app, "POST", path, f.token, key, body), 200, response.CodeSuccess)
	// Seeded route permissions must include every implemented receiving API.
	for _, route := range domain.ReceivingRoutes() {
		var n int64
		if e := f.container.DB.Model(&domain.Permission{}).Where("code = ?", domain.APIPermissionCode(route.Method, "/api/v1"+route.Path)).Count(&n).Error; e != nil || n != 1 {
			t.Fatalf("permission missing %s %s: %v", route.Method, route.Path, e)
		}
	}
	role := managedCreate[domain.Role](t, f.app, f.token, "/api/v1/roles", map[string]any{"code": "receiving-read", "name": "Receiving read"})
	ids := permissionIDs(t, f.container, domain.APIPermissionCode("GET", "/api/v1/receipts/:id"), domain.APIPermissionCode("GET", "/api/v1/asset-attachments/:id/content"))
	expectCode(t, assignRolePermissions(t, f.app, f.token, role.ID, ids), 200, response.CodeSuccess)
	createLocalUser(t, f.app, f.token, "receiving-reader", map[string]any{"role_ids": []uuid.UUID{role.ID}})
	reader := tokenFor(t, f.app, "receiving-reader", "Str0ng!pass")
	expectCode(t, receivingRequest(t, f.app, "GET", "/receipts/"+rec.ID.String(), reader, "", nil), 200, response.CodeSuccess)
	expectCode(t, receivingRequest(t, f.app, "POST", path, reader, uuid.NewString(), body), 403, response.CodePermissionDenied)
	supplyPath := "/model-management/device-models/" + catalogModelID(t, f).String() + "/suppliers"
	expectCode(t, receivingRequest(t, f.app, "GET", supplyPath, reader, "", nil), 403, response.CodePermissionDenied)
	expectCode(t, receivingRequest(t, f.app, "POST", supplyPath, reader, uuid.NewString(), map[string]any{"supplier_ids": []uuid.UUID{f.order.SupplierID}}), 403, response.CodePermissionDenied)
	var photo domain.AssetAttachment
	if e := f.container.DB.Where("receipt_item_id = ?", item.ID).First(&photo).Error; e != nil {
		t.Fatal(e)
	}
	download := func(token string) int {
		req := httptest.NewRequest("GET", "/api/v1/asset-attachments/"+photo.ID.String()+"/content", nil)
		req.Header.Set("Authorization", token)
		res, e := f.app.Test(req)
		if e != nil {
			t.Fatal(e)
		}
		defer res.Body.Close()
		if res.StatusCode == 200 {
			raw, e := io.ReadAll(res.Body)
			if e != nil || !bytes.Equal(raw, photo.Content) {
				t.Fatal("evidence content mismatch")
			}
		}
		return res.StatusCode
	}
	if got := download(reader); got != 200 {
		t.Fatalf("authorized image got %d", got)
	}
	// Giving the content route alone cannot expose a receipt without read access.
	ids = permissionIDs(t, f.container, domain.APIPermissionCode("GET", "/api/v1/asset-attachments/:id/content"))
	expectCode(t, assignRolePermissions(t, f.app, f.token, role.ID, ids), 200, response.CodeSuccess)
	if got := download(reader); got != 403 {
		t.Fatalf("image accessible without parent read: %d", got)
	}
}

func TestReceivingConfigurationHistorySurvivesFutureMovement(t *testing.T) {
	f := newReceivingFixture(t, 2)
	a, _ := f.draft(t, "ORIGINAL-A")
	b, _ := f.draft(t, "ORIGINAL-B")
	for _, rec := range []domain.Receipt{a, b} {
		receivingOK[domain.ReceiptResult](t, f.app, "POST", "/receipts/"+rec.ID.String()+"/complete", f.token, map[string]any{"expected_version": rec.Version})
	}
	var devices []domain.AssetDevice
	if e := f.container.DB.Order("serial_number").Find(&devices).Error; e != nil || len(devices) != 2 {
		t.Fatalf("devices: %v", e)
	}
	var original []domain.ReceiptBaselineItem
	var base domain.ReceiptBaseline
	if e := f.container.DB.First(&base, "device_id = ?", devices[0].ID).Error; e != nil {
		t.Fatal(e)
	}
	if e := f.container.DB.Order("id").Find(&original, "baseline_id = ?", base.ID).Error; e != nil {
		t.Fatal(e)
	}
	before, e := json.Marshal(original)
	if e != nil {
		t.Fatal(e)
	}
	// This is a database fixture for a future movement command, not a public API.
	if e = f.container.DB.Transaction(func(tx *gorm.DB) error {
		now := time.Now().UTC()
		remove := domain.AssetAction{ID: uuid.New(), Kind: "future_test_remove", ResourceID: devices[0].ID, ActorUserID: a.CreatedBy, Before: datatypes.NewJSONType(jsontext.Value("null")), After: datatypes.NewJSONType(jsontext.Value("null"))}
		if e := tx.Create(&remove).Error; e != nil {
			return e
		}
		install := domain.AssetAction{ID: uuid.New(), Kind: "future_test_install", ResourceID: devices[0].ID, ActorUserID: a.CreatedBy, Before: datatypes.NewJSONType(jsontext.Value("null")), After: datatypes.NewJSONType(jsontext.Value("null"))}
		if e := tx.Create(&install).Error; e != nil {
			return e
		}
		for i, d := range devices {
			var allocs []domain.PartAllocation
			if e := tx.Order("id").Limit(8).Find(&allocs, "device_id = ? AND ended_recorded_at IS NULL", d.ID).Error; e != nil {
				return e
			}
			for _, allocation := range allocs {
				if e := tx.Model(&domain.PartAllocation{}).Where("id = ?", allocation.ID).Updates(map[string]any{"ended_recorded_at": now, "removed_at": now, "end_action_id": remove.ID}).Error; e != nil {
					return e
				}
				movement := domain.PartMovement{ID: uuid.New(), PartItemID: allocation.PartItemID, ActionID: remove.ID, EventType: "remove", FromDeviceID: &d.ID, ToCustodyLocationID: d.CurrentCustodyLocationID, RecordedAt: now}
				if e := tx.Create(&movement).Error; e != nil {
					return e
				}
				fields := map[string]any{"kind": "stored", "allocation_id": nil, "custody_location_id": d.CurrentCustodyLocationID, "last_action_id": remove.ID}
				if i == 1 {
					next := domain.PartAllocation{ID: uuid.New(), PartItemID: allocation.PartItemID, DeviceID: devices[0].ID, InstalledAt: &now, RecordedAt: now, StartActionID: install.ID}
					if e := tx.Create(&next).Error; e != nil {
						return e
					}
					fields = map[string]any{"kind": "installed", "allocation_id": next.ID, "custody_location_id": nil, "last_action_id": install.ID}
					ev := domain.PartMovement{ID: uuid.New(), PartItemID: allocation.PartItemID, ActionID: install.ID, EventType: "install", FromCustodyLocationID: d.CurrentCustodyLocationID, ToDeviceID: &devices[0].ID, RecordedAt: now}
					if e := tx.Create(&ev).Error; e != nil {
						return e
					}
				}
				if e := tx.Model(&domain.PartPlacement{}).Where("part_item_id = ?", allocation.PartItemID).Updates(fields).Error; e != nil {
					return e
				}
			}
			if e := tx.Model(&domain.AssetDevice{}).Where("id = ?", d.ID).Update("configuration_version", 2).Error; e != nil {
				return e
			}
		}
		return nil
	}); e != nil {
		t.Fatal(e)
	}
	ledger := receivingOK[domain.AssetRows[domain.DeviceLedgerInfo]](t, f.app, "GET", "/assets/devices?receipt_number="+b.Number, f.token, nil)
	if len(ledger.Items) != 1 || len(ledger.Items[0].Hardware) != 1 || ledger.Items[0].Hardware[0].Quantity != 8 {
		t.Fatalf("ended installations counted as current: %+v", ledger)
	}
	snapshot := receivingOK[struct {
		Hardware []domain.HardwareGroup `json:"hardware"`
	}](t, f.app, "GET", "/assets/devices/"+devices[1].ID.String()+"/original-configuration", f.token, nil)
	if len(snapshot.Hardware) != 1 || snapshot.Hardware[0].Quantity != 16 {
		t.Fatalf("original configuration changed: %+v", snapshot.Hardware)
	}
	var afterRows []domain.ReceiptBaselineItem
	if e = f.container.DB.Order("id").Find(&afterRows, "baseline_id = ?", base.ID).Error; e != nil {
		t.Fatal(e)
	}
	after, e := json.Marshal(afterRows)
	if e != nil || !bytes.Equal(before, after) {
		t.Fatal("movement changed original membership")
	}
	diff := receivingOK[struct {
		Items []struct {
			Change string `json:"change"`
		} `json:"items"`
		Total int64 `json:"total"`
	}](t, f.app, "GET", "/assets/devices/"+devices[0].ID.String()+"/configuration-diff?page_size=100", f.token, nil)
	counts := map[string]int{}
	for _, row := range diff.Items {
		counts[row.Change]++
	}
	if counts["removed"] != 8 || counts["added"] != 8 || counts["unchanged"] != 8 {
		t.Fatalf("wrong same-model replacement diff: %+v", counts)
	}
	expectCode(t, receivingRequest(t, f.app, "GET", "/assets/devices/"+devices[0].ID.String()+"/current-configuration?expected_configuration_version=1", f.token, "", nil), 409, response.CodeResourceConflict)
	var place domain.PartPlacement
	if e = f.container.DB.First(&place, "kind = ?", "installed").Error; e != nil {
		t.Fatal(e)
	}
	if e = f.container.DB.Model(&place).Updates(map[string]any{"kind": "stored", "allocation_id": nil, "custody_location_id": devices[0].CurrentCustodyLocationID}).Error; e == nil {
		t.Fatal("database allowed installed component to also become stored")
	}
}

func TestReceivingBatchActualQuantityAndRejection(t *testing.T) {
	f := newReceivingFixture(t, 10)
	rec := receivingOK[domain.Receipt](t, f.app, "POST", "/receipts", f.token, map[string]any{"purchase_batch_id": f.order.ID})
	for i := range 6 {
		rec, _ = f.addDraftItem(t, rec, "BATCH-"+strconv.Itoa(i))
	}
	rec, rejected := f.addDraftItem(t, rec, "REJECTED-ONE")
	updated := receivingOK[struct {
		ReceiptVersion int64 `json:"receipt_version"`
	}](t, f.app, "PUT", "/receipts/"+rec.ID.String()+"/items/"+rejected.ID.String(), f.token, map[string]any{"expected_version": rec.Version, "data": map[string]any{"serial_number": "REJECTED-ONE", "inspection_result": "reject", "inspected_at": time.Now().Add(-time.Minute), "reject_reason": "外观损坏", "configuration_confirmed": false}})
	rec.Version = updated.ReceiptVersion
	result := receivingOK[domain.ReceiptResult](t, f.app, "POST", "/receipts/"+rec.ID.String()+"/complete", f.token, map[string]any{"expected_version": rec.Version})
	if result.AcceptedDeviceCount != 6 || result.RejectedDeviceCount != 1 || result.CreatedPartCount != 96 {
		t.Fatalf("unexpected batch result %+v", result)
	}
	order := receivingOK[struct {
		AcceptedQuantity  int `json:"accepted_quantity"`
		RemainingQuantity int `json:"remaining_quantity"`
	}](t, f.app, "GET", "/arrival-orders/"+f.order.ID.String(), f.token, nil)
	if order.AcceptedQuantity != 6 || order.RemainingQuantity != 4 {
		t.Fatalf("unexpected remaining %+v", order)
	}
	var n int64
	if e := f.container.DB.Model(&domain.AssetDevice{}).Where("source_receipt_item_id = ?", rejected.ID).Count(&n).Error; e != nil || n != 0 {
		t.Fatal("rejected device created an asset")
	}
	var part domain.AssetPart
	if e := f.container.DB.First(&part).Error; e != nil {
		t.Fatal(e)
	}
	// Child routes must not accept an item belonging to a different receipt.
	other := receivingOK[domain.Receipt](t, f.app, "POST", "/receipts", f.token, map[string]any{"purchase_batch_id": f.order.ID})
	expectCode(t, receivingRequest(t, f.app, "GET", "/receipts/"+other.ID.String()+"/items/"+rejected.ID.String(), f.token, "", nil), 404, response.CodeManagedNotFound)
	page := receivingOK[response.PageData[domain.AssetPart]](t, f.app, "GET", "/assets/components?serial_status=missing&page_size=100", f.token, nil)
	if page.Total != 96 {
		t.Fatalf("component query total=%d", page.Total)
	}
}

func TestReceivingUsesActualComponentQuantity(t *testing.T) {
	f := newReceivingFixture(t, 1)
	rec, item := f.draft(t, "ACTUAL-EIGHT")
	itemPath := "/receipts/" + rec.ID.String() + "/items/" + item.ID.String()
	parts := receivingOK[response.PageData[domain.ReceiptComponent]](t, f.app, "GET", itemPath+"/components", f.token, nil)
	if len(parts.Items) != 16 {
		t.Fatalf("expected 16 planned components, got %d", len(parts.Items))
	}
	for _, part := range parts.Items[:8] {
		deleted := receivingOK[struct {
			ReceiptVersion int64 `json:"receipt_version"`
		}](t, f.app, "DELETE", itemPath+"/components/"+part.ID.String()+"?expected_version="+strconv.FormatInt(rec.Version, 10), f.token, nil)
		rec.Version = deleted.ReceiptVersion
	}
	preview := receivingOK[domain.ReceiptPreview](t, f.app, "POST", "/receipts/"+rec.ID.String()+"/preview", f.token, map[string]any{"expected_version": rec.Version})
	if preview.CanComplete {
		t.Fatal("unexplained configuration difference was accepted")
	}
	updated := receivingOK[struct {
		ReceiptVersion int64 `json:"receipt_version"`
	}](t, f.app, "PUT", itemPath, f.token, map[string]any{"expected_version": rec.Version, "data": map[string]any{"serial_number": "ACTUAL-EIGHT", "location": map[string]any{"warehouse_id": f.warehouse.ID}, "inspection_result": "pass", "inspected_at": time.Now().Add(-time.Minute).UTC(), "configuration_confirmed": true, "difference_reason": "实际交付 8 根内存"}})
	result := receivingOK[domain.ReceiptResult](t, f.app, "POST", "/receipts/"+rec.ID.String()+"/complete", f.token, map[string]any{"expected_version": updated.ReceiptVersion})
	if result.CreatedPartCount != 8 {
		t.Fatalf("created %d parts instead of actual 8", result.CreatedPartCount)
	}
	var baselineCount int64
	if err := f.container.DB.Model(&domain.ReceiptBaselineItem{}).Count(&baselineCount).Error; err != nil || baselineCount != 8 {
		t.Fatalf("baseline count=%d error=%v", baselineCount, err)
	}
}

func (f receivingFixture) uploadPhoto(t *testing.T, path string, version int64) []byte {
	t.Helper()
	body := bytes.Buffer{}
	w := multipart.NewWriter(&body)
	if e := w.WriteField("expected_version", strconv.FormatInt(version, 10)); e != nil {
		t.Fatal(e)
	}
	part, e := w.CreateFormFile("file", "evidence.png")
	if e != nil {
		t.Fatal(e)
	}
	img := image.NewRGBA(image.Rect(0, 0, 2, 2))
	img.Set(0, 0, color.White)
	if e = png.Encode(part, img); e != nil {
		t.Fatal(e)
	}
	if e = w.Close(); e != nil {
		t.Fatal(e)
	}
	req := httptest.NewRequest("POST", "/api/v1"+path, &body)
	req.Header.Set("Content-Type", w.FormDataContentType())
	req.Header.Set("Authorization", f.token)
	req.Header.Set("Idempotency-Key", uuid.NewString())
	res, e := f.app.Test(req)
	if e != nil {
		t.Fatal(e)
	}
	defer res.Body.Close()
	raw, e := io.ReadAll(res.Body)
	if e != nil {
		t.Fatal(e)
	}
	if res.StatusCode != 200 {
		t.Fatalf("upload failed: %s", raw)
	}
	return raw
}

func TestQuickReceivingRollbackAndReplay(t *testing.T) {
	f := newReceivingFixture(t, 2)
	path := "/receiving-jobs/" + f.order.ID.String()
	scan := map[string]any{"serial_number": "QUICK-001", "line_id": f.line.ID, "location": map[string]any{"warehouse_id": f.warehouse.ID}}
	item := receivingOK[domain.QuickItem](t, f.app, "POST", path+"/scans", f.token, scan)
	again := receivingOK[domain.QuickItem](t, f.app, "POST", path+"/scans", f.token, scan)
	if again.ID != item.ID {
		t.Fatal("duplicate scan created another device")
	}
	body := map[string]any{"items": []any{map[string]any{"id": item.ID, "version": item.Version}}}
	if res := receivingRequest(t, f.app, "POST", path+"/submit", f.token, uuid.NewString(), body); res.Status != 409 {
		t.Fatalf("expected missing evidence conflict: %+v", res)
	}
	root := path + "/items/" + item.ID.String()
	raw := f.uploadPhoto(t, root+"/photos", 0)
	var uploaded response.Envelope[domain.QuickItem]
	if err := json.Unmarshal(raw, &uploaded); err != nil || uploaded.Data.PhotoCount != 1 {
		t.Fatalf("unexpected photo result: %s", raw)
	}
	body["items"] = []any{map[string]any{"id": item.ID, "version": uploaded.Data.Version}}
	key := uuid.NewString()
	for range 2 {
		res := receivingRequest(t, f.app, "POST", path+"/submit", f.token, key, body)
		expectCode(t, res, 200, response.CodeSuccess)
		if result := decode[domain.ReceiptResult](t, res.Data); result.AcceptedDeviceCount != 1 || result.CreatedPartCount != 16 {
			t.Fatalf("unexpected result %+v", result)
		}
	}
	var photos, receipts int64
	if err := f.container.DB.Table("core_attachment").Where("baseline_id IS NOT NULL").Count(&photos).Error; err != nil || photos != 1 {
		t.Fatalf("baseline photos %d error %v", photos, err)
	}
	if err := f.container.DB.Table("ast_receipt").Count(&receipts).Error; err != nil || receipts != 1 {
		t.Fatalf("receipts %d error %v", receipts, err)
	}
}

func TestQuickBatchRegistration(t *testing.T) {
	f := newReceivingFixture(t, 1200)
	path := "/receiving-jobs/" + f.order.ID.String()
	for start := 0; start < 1200; start += 100 {
		sn := make([]string, 100)
		for i := range sn {
			sn[i] = "BULK-" + strconv.Itoa(10000+start+i)
		}
		body := map[string]any{"serial_numbers": sn, "line_id": f.line.ID, "location": map[string]any{"warehouse_id": f.warehouse.ID}}
		if n := receivingOK[int](t, f.app, "POST", path+"/scans/batch", f.token, body); n != 100 {
			t.Fatalf("registered %d items", n)
		}
	}
	list := receivingOK[response.PageData[domain.QuickItem]](t, f.app, "GET", path+"/items?page=12&page_size=100&state=pending", f.token, nil)
	if list.Total != 1200 || len(list.Items) != 100 {
		t.Fatalf("total %d, last page %d", list.Total, len(list.Items))
	}
	lookup := func(lineID uuid.UUID, serial string) response.PageData[domain.QuickItem] {
		t.Helper()
		return receivingOK[response.PageData[domain.QuickItem]](t, f.app, "GET", path+"/items?page_size=1&line_id="+lineID.String()+"&serial_number="+serial, f.token, nil)
	}
	if match := lookup(f.line.ID, "bulk-10000"); match.Total != 1 || len(match.Items) != 1 || match.Items[0].SerialNumber != "BULK-10000" {
		t.Fatalf("exact SN mismatch: %+v", match)
	}
	if lookup(f.line.ID, "BULK-10").Total != 0 || lookup(uuid.New(), "BULK-10000").Total != 0 {
		t.Fatal("camera lookup matched a partial serial or another line")
	}
	item := list.Items[0]
	receivingOK[domain.QuickItem](t, f.app, "DELETE", path+"/items/"+item.ID.String()+"?expected_version="+strconv.FormatInt(item.Version, 10), f.token, nil)
}

func TestReceivingBrocadePanelMapping(t *testing.T) {
	f := receivingFixtureForKind(t, "optical_module", 1)
	root := "/model-management/device-models"
	path := root + "/" + catalogModelID(t, f).String()
	rec, _ := f.draft(t, "SNS-01")
	receivingOK[domain.ReceiptResult](t, f.app, "POST", "/receipts/"+rec.ID.String()+"/complete", f.token, map[string]any{"expected_version": rec.Version})
	check := func(want string) {
		t.Helper()
		rows := receivingOK[response.PageData[domain.DeviceLedgerInfo]](t, f.app, "GET", "/assets/devices?category=fc_switch", f.token, nil)
		if len(rows.Items) != 1 || rows.Items[0].ModelName != "SNS3664" || rows.Items[0].BrocadeModel != want {
			t.Fatalf("expected SNS3664 mapped to %q, got %+v", want, rows.Items)
		}
	}
	check("G620")
	m := receivingOK[domain.CatalogModel](t, f.app, "GET", path, f.token, nil)
	for _, input := range []map[string]any{
		{"manufacturer_id": m.ManufacturerID, "category": "server", "model_name": "R760", "name": "Server", "brocade_model": "G620"},
		{"manufacturer_id": m.ManufacturerID, "category": "fc_switch", "model_name": "Unsupported", "name": "Switch", "brocade_model": "unknown"},
	} {
		expectCode(t, receivingRequest(t, f.app, "POST", root, f.token, uuid.NewString(), input), 400, response.CodeParamInvalid)
	}
	for _, tc := range []struct {
		value *string
		want  string
	}{{nil, "G620"}, {new("GENERIC"), "GENERIC"}, {new("6510"), "6510"}, {new(""), ""}} {
		data := map[string]any{"name": m.Name}
		if tc.value != nil {
			data["brocade_model"] = *tc.value
		}
		m = receivingOK[domain.CatalogModel](t, f.app, "PUT", path, f.token, map[string]any{"expected_version": m.Version, "data": data})
		check(tc.want)
	}
}

func TestReceivingSANLedger(t *testing.T) {
	f := receivingFixtureForKind(t, "optical_module", 1)
	rec, _ := f.draft(t, "SAN-001")
	receivingOK[domain.ReceiptResult](t, f.app, "POST", "/receipts/"+rec.ID.String()+"/complete", f.token, map[string]any{"expected_version": rec.Version})
	var d domain.AssetDevice
	if err := f.container.DB.First(&d).Error; err != nil {
		t.Fatal(err)
	}
	path := "/assets/devices/" + d.ID.String()
	rows := []domain.LogicalObject{
		{Kind: "port", Name: "3/12", Context: "A", FID: new(10), Attributes: map[string]string{"index": "90"}},
		{Kind: "endpoint", Name: "1000000000000001", Context: "A", FID: new(10), Attributes: map[string]string{"role": "initiator", "port": "3/12"}},
		{Kind: "endpoint", Name: "5000000000000001", Context: "A", FID: new(10), Attributes: map[string]string{"role": "target", "storage": "array"}},
		{Kind: "alias", Name: "hba", Context: "A", FID: new(10), Members: []string{"1000000000000001"}},
		{Kind: "zone", Name: "db", Context: "A", FID: new(10), Members: []string{"hba", "5000000000000001"}},
		{Kind: "defined_config", Name: "cfg", Context: "A", FID: new(10), Members: []string{"db"}},
		{Kind: "active_config", Name: "cfg", Context: "A", FID: new(10), Members: []string{"db"}},
		{Kind: "effective_zone", Name: "db", Context: "A", FID: new(10), Members: []string{"1000000000000001", "5000000000000001"}},
		{Kind: "mapping", Name: "LUN 12", Context: "A", FID: new(10), Members: []string{"1000000000000001", "5000000000000001"}},
	}
	in := map[string]any{"expected_version": 0, "objects": rows}
	expectCode(t, receivingRequest(t, f.app, "PUT", path+"/san", f.token, uuid.NewString(), map[string]any{"expected_version": 0, "objects": rows[1:]}), 400, response.CodeParamInvalid)
	first := receivingOK[domain.SANLedger](t, f.app, "PUT", path+"/san", f.token, in)
	if first.Version != 1 || first.UpdatedBy == uuid.Nil {
		t.Fatalf("missing audit fields: %+v", first)
	}
	expectCode(t, receivingRequest(t, f.app, "PUT", path+"/san", f.token, uuid.NewString(), in), 409, response.CodeResourceConflict)
	in["expected_version"] = 1
	rows[1].Attributes["server"] = "db01"
	receivingOK[domain.SANLedger](t, f.app, "PUT", path+"/san", f.token, in)
	receivingOK[map[string]any](t, f.app, "POST", path+"/observations", f.token, map[string]any{"source": "test", "observed_at": time.Now().Add(-time.Minute), "health": "healthy", "logical_config": []domain.LogicalObject{{Kind: "defined_config", Name: "cfgA"}}})
	detail := receivingOK[struct {
		SAN         domain.SANLedger            `json:"san"`
		Observation domain.EquipmentObservation `json:"observation"`
	}](t, f.app, "GET", path, f.token, nil)
	if detail.SAN.Version != 2 || len(detail.SAN.Objects) != len(rows) || detail.SAN.Objects[1].Attributes["server"] != "db01" || detail.Observation.Source != "test" {
		t.Fatalf("ledger lost: %+v", detail)
	}
}
