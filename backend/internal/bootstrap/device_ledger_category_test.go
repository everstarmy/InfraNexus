package bootstrap

import (
	"strconv"
	"testing"
	"time"

	"github.com/google/uuid"

	"infranexus/internal/core/response"
	"infranexus/internal/domain"
)

func receiveLedgerDevices(t *testing.T, fixture receivingFixture, serials ...string) {
	t.Helper()
	receipt, _ := fixture.draft(t, serials[0])
	for _, serial := range serials[1:] {
		receipt, _ = fixture.addDraftItem(t, receipt, serial)
	}
	result := receivingOK[domain.ReceiptResult](t, fixture.app, "POST", "/receipts/"+receipt.ID.String()+"/complete", fixture.token,
		map[string]any{"expected_version": receipt.Version})
	if result.AcceptedDeviceCount != len(serials) {
		t.Fatalf("expected %d accepted devices, got %d", len(serials), result.AcceptedDeviceCount)
	}
}

func ledgerCategoryReceivingPlan(t *testing.T, fixture receivingFixture, category, name string) receivingFixture {
	t.Helper()
	app, token := fixture.app, fixture.token
	supplier := fixture.order.SupplierID
	model := receivingOK[domain.CatalogModel](t, app, "POST", "/model-management/device-models", token,
		map[string]any{"name": name, "model_name": name, "category": category, "manufacturer_id": supplier})
	root := "/model-management/device-models/" + model.ID.String()
	receivingOK[[]domain.SupplierDeviceModel](t, app, "POST", root+"/suppliers", token,
		map[string]any{"supplier_ids": []uuid.UUID{supplier}})
	receivingOK[domain.CatalogModel](t, app, "PUT", root+"/physical-spec", token,
		map[string]any{"expected_version": model.Version, "data": map[string]any{"mounting_type": "rack", "height_u": 2, "spec": map[string]any{"schema_version": 1}}})
	revision := receivingOK[domain.CatalogRevision](t, app, "POST", root+"/revisions", token, map[string]any{})
	revision = receivingOK[domain.CatalogRevision](t, app, "POST", root+"/revisions/"+revision.ID.String()+"/publish", token,
		map[string]any{"expected_version": revision.Version})
	order := receivingOK[domain.ArrivalOrder](t, app, "POST", "/arrival-orders", token,
		map[string]any{"name": name, "supplier_id": supplier})
	path := "/arrival-orders/" + order.ID.String()
	line := receivingOK[struct {
		Line         domain.ArrivalLine `json:"line"`
		OrderVersion int64              `json:"order_version"`
	}](t, app, "POST", path+"/lines", token, map[string]any{
		"expected_version": order.Version, "device_model_revision_id": revision.ID,
		"planned_quantity": 1, "configuration_source": "model",
	})
	version := uploadTestContract(t, app, token, order.ID, line.OrderVersion)
	fixture.order = receivingOK[domain.ArrivalOrder](t, app, "POST", path+"/submit", token,
		testPrices(version, line.Line.ID))
	fixture.line = line.Line
	return fixture
}

func TestDeviceLedgerCategoryBeforePagination(t *testing.T) {
	f := newReceivingFixture(t, 2)
	receiveLedgerDevices(t, f, "LEDGER-SERVER-01", "LEDGER-SERVER-02")
	receiveLedgerDevices(t, ledgerCategoryReceivingPlan(t, f, "storage", "Array 6000"), "LEDGER-STORAGE-01")
	receiveLedgerDevices(t, ledgerCategoryReceivingPlan(t, f, "fc_switch", "FC 64"), "LEDGER-FC-01")

	type ledgerRow struct {
		Equipment *struct {
			Facts []struct {
				Key string `json:"key"`
			} `json:"facts"`
		} `json:"equipment"`
		domain.AssetDevice
		domain.DeviceLedgerInfo
	}
	const root = "/assets/devices?"
	list := func(query string) response.PageData[ledgerRow] {
		t.Helper()
		return receivingOK[response.PageData[ledgerRow]](t, f.app, "GET", root+query, f.token, nil)
	}

	if all := list("page_size=10"); all.Total != 4 || len(all.Items) != 4 {
		t.Fatalf("unfiltered ledger has %d assets and %d rows", all.Total, len(all.Items))
	}
	servers := make(map[uuid.UUID]bool)
	for page := 1; page <= 2; page++ {
		result := list("category=server&page_size=1&page=" + strconv.Itoa(page))
		if result.Total != 2 || len(result.Items) != 1 || result.Page != page {
			t.Fatalf("wrong server page %d, total=%d rows=%d", page, result.Total, len(result.Items))
		}
		row := result.Items[0]
		if row.Category != "server" || servers[row.ID] || row.PhysicalSpec == nil ||
			row.PhysicalSpec.Data().HeightU == nil || *row.PhysicalSpec.Data().HeightU != 2 ||
			len(row.Hardware) != 1 || row.Hardware[0].Kind != "memory" || row.Hardware[0].Quantity != 16 {
			t.Fatalf("server row has the wrong category, chassis or hardware: %+v", row)
		}
		servers[row.ID] = true
	}
	for _, category := range []string{"storage", "fc_switch"} {
		page := list("category=" + category + "&lifecycle_state=in_stock")
		if page.Total != 1 || len(page.Items) != 1 || page.Items[0].Category != category {
			t.Fatalf("wrong count or classification for %s", category)
		}
	}
	for _, category := range []string{"server", "storage", "fc_switch"} {
		page := list("category=" + category)
		row := page.Items[0]
		detail := receivingOK[struct {
			ledgerRow
			Monitoring struct {
				Status  string `json:"status"`
				Metrics []struct {
					Key      string `json:"key"`
					Readings []any  `json:"readings"`
				} `json:"metrics"`
			} `json:"monitoring"`
		}](t, f.app, "GET", "/assets/devices/"+row.ID.String(), f.token, nil)
		if row.Equipment == nil || detail.Equipment == nil || len(row.Equipment.Facts) == 0 || row.Equipment.Facts[0].Key != detail.Equipment.Facts[0].Key || detail.Monitoring.Status != "not_connected" || len(detail.Monitoring.Metrics) != 3 {
			t.Fatalf("incorrect specialty API for %s: %+v", category, detail)
		}
		for _, metric := range detail.Monitoring.Metrics {
			if metric.Readings == nil || len(metric.Readings) != 0 {
				t.Fatalf("unexpected observed data for %s", metric.Key)
			}
		}
	}
	if mismatch := list("category=server&search=LEDGER-FC"); mismatch.Total != 0 || len(mismatch.Items) != 0 {
		t.Fatal("search returned a device from another category")
	}
	expectCode(t, receivingRequest(t, f.app, "GET", root+"category=unknown", f.token, "", nil),
		400, response.CodeParamInvalid)
}

func TestServerRackFilterOptionsByRoom(t *testing.T) {
	_, app, _ := setupTestApp(t)
	token := adminToken(t, app)
	center := createTestLocation(t, app, token, "datacenter", "机柜筛选中心", nil,
		map[string]any{"address": "测试地址", "contact": map[string]any{"name": "测试"}})
	building := createTestLocation(t, app, token, "building", "机柜筛选楼栋", &center.UID, map[string]any{})
	roomA := createTestLocation(t, app, token, "room", "机房甲", &building.UID, map[string]any{"floor": 1})
	roomB := createTestLocation(t, app, token, "room", "机房乙", &building.UID, map[string]any{"floor": 1})
	createRack := func(room uuid.UUID, name string, column int) uuid.UUID {
		t.Helper()
		return createTestLocation(t, app, token, "rack", name, &room,
			map[string]any{"row": "A", "column": column, "height_u": 42}).UID
	}
	rackA := createRack(roomA.UID, "RACK-01", 1)
	createRack(roomA.UID, "RACK-02", 2)
	rackB := createRack(roomB.UID, "RACK-03", 1)

	const path = "/assets/devices/filter-options?kind=rack"
	options := func(query string) response.PageData[domain.DeviceFilterOption] {
		t.Helper()
		return receivingOK[response.PageData[domain.DeviceFilterOption]](t, app, "GET", path+query, token, nil)
	}
	if all := options(""); all.Total != 3 {
		t.Fatalf("expected three racks without room scope, got %d", all.Total)
	}
	roomScope := "&room_id=" + roomA.UID.String()
	if page := options(roomScope + "&search=RACK&page_size=1"); page.Total != 2 ||
		len(page.Items) != 1 || page.Items[0].ID != rackA {
		t.Fatalf("room scope not applied before search and pagination: %+v", page)
	}
	if option := options(roomScope + "&option_id=" + rackB.String()); option.Total != 0 {
		t.Fatalf("option lookup returned a rack from another room: %+v", option)
	}
	if option := options("&room_id=" + roomB.UID.String() + "&option_id=" + rackB.String()); option.Total != 1 ||
		len(option.Items) != 1 || option.Items[0].ID != rackB {
		t.Fatalf("could not resolve a rack in the requested room: %+v", option)
	}
	expectCode(t, receivingRequest(t, app, "GET", path+"&room_id=invalid", token, "", nil),
		400, response.CodeParamInvalid)
}

func TestEquipmentAlertHandlingAndTelemetryIntegration(t *testing.T) {
	f := newReceivingFixture(t, 1)
	receiveLedgerDevices(t, f, "ALERT-SERVER-01")
	list := receivingOK[response.PageData[struct {
		domain.AssetDevice
	}]](t, f.app, "GET", "/assets/devices?category=server", f.token, nil)
	if len(list.Items) != 1 {
		t.Fatalf("expected 1 server, got %d", len(list.Items))
	}
	deviceID := list.Items[0].ID.String()

	t1 := time.Now().UTC().Add(-2 * time.Minute).Format(time.RFC3339)
	receivingOK[map[string]any](t, f.app, "POST", "/assets/devices/"+deviceID+"/observations", f.token, map[string]any{
		"source":      "Redfish Collector",
		"observed_at": t1,
		"health":      "degraded",
		"firmware":    "iDRAC 7.10.30.00",
		"alerts": []map[string]any{
			{"code": "TEMP_HIGH", "level": "critical", "subject": "CPU 1", "message": "进风温度超过阈值"},
		},
		"metrics": []map[string]any{
			{"key": "inlet_temperature", "subject": "Front", "value": 37.2},
		},
	})

	type detailView struct {
		Observation  *domain.EquipmentObservation   `json:"observation"`
		AlertHistory []domain.EquipmentAlertHandling `json:"alert_history"`
		Monitoring   struct {
			Status  string `json:"status"`
			Metrics []struct {
				Key      string `json:"key"`
				Readings []struct {
					Subject string  `json:"subject"`
					Value   float64 `json:"value"`
				} `json:"readings"`
			} `json:"metrics"`
		} `json:"monitoring"`
	}
	detail := receivingOK[detailView](t, f.app, "GET", "/assets/devices/"+deviceID, f.token, nil)
	if detail.Observation == nil || detail.Observation.Alerts == nil || len(*detail.Observation.Alerts) != 1 {
		t.Fatalf("expected 1 alert in observation, got %+v", detail.Observation)
	}
	fp := (*detail.Observation.Alerts)[0].Fingerprint
	if fp == "" {
		t.Fatal("expected backend to populate alert fingerprint")
	}
	if detail.Monitoring.Status != "connected" || len(detail.Monitoring.Metrics[0].Readings) != 1 || detail.Monitoring.Metrics[0].Readings[0].Value != 37.2 {
		t.Fatalf("expected connected telemetry reading, got %+v", detail.Monitoring)
	}

	ack := receivingOK[domain.EquipmentAlertHandling](t, f.app, "POST", "/assets/devices/"+deviceID+"/alerts/handle", f.token, map[string]any{
		"fingerprint": fp,
		"status":      "acknowledged",
		"note":        "值班人员已接单排查",
	})
	if ack.Status != "acknowledged" || len(ack.History) != 1 || ack.HandledByName == "" {
		t.Fatalf("unexpected ack handling result: %+v", ack)
	}
	resolved := receivingOK[domain.EquipmentAlertHandling](t, f.app, "POST", "/assets/devices/"+deviceID+"/alerts/handle", f.token, map[string]any{
		"fingerprint": fp,
		"status":      "resolved",
		"note":        "已调整冷通道风阀",
	})
	if resolved.Status != "resolved" || len(resolved.History) != 2 {
		t.Fatalf("unexpected resolved handling result: %+v", resolved)
	}

	listAfter := receivingOK[response.PageData[struct {
		ObservationSummary *domain.ObservationSummary `json:"observation_summary"`
	}]](t, f.app, "GET", "/assets/devices?category=server", f.token, nil)
	if listAfter.Items[0].ObservationSummary == nil ||
		listAfter.Items[0].ObservationSummary.ActiveAlertCount != 1 ||
		listAfter.Items[0].ObservationSummary.UnhandledAlertCount != 0 {
		t.Fatalf("unexpected list observation_summary: %+v", listAfter.Items[0].ObservationSummary)
	}

	t2 := time.Now().UTC().Add(-1 * time.Minute).Format(time.RFC3339)
	receivingOK[map[string]any](t, f.app, "POST", "/assets/devices/"+deviceID+"/observations", f.token, map[string]any{
		"source":      "Redfish Collector",
		"observed_at": t2,
		"health":      "healthy",
		"alerts":      []any{},
	})
	detailRecovered := receivingOK[detailView](t, f.app, "GET", "/assets/devices/"+deviceID, f.token, nil)
	if len(detailRecovered.AlertHistory) != 1 || detailRecovered.AlertHistory[0].Fingerprint != fp {
		t.Fatalf("expected resolved alert to move to alert_history, got %+v", detailRecovered.AlertHistory)
	}

	manual := receivingOK[domain.EquipmentAlertHandling](t, f.app, "POST", "/assets/devices/"+deviceID+"/alerts/handle", f.token, map[string]any{
		"level":   "warning",
		"subject": "前部面板指示灯",
		"message": "巡检发现定位灯常亮",
		"status":  "in_progress",
		"note":    "现场巡检登记并跟进",
	})
	if manual.Fingerprint == "" || manual.Status != "in_progress" {
		t.Fatalf("unexpected manual alert result: %+v", manual)
	}
}
