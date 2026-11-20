package bootstrap

import (
	"sync"
	"testing"

	"github.com/google/uuid"

	"infranexus/internal/core/response"
	"infranexus/internal/domain"
)

func TestSupplyModelMaintenanceAndArrivalEnforcement(t *testing.T) {
	f := newReceivingFixture(t, 1)
	modelPath := "/model-management/device-models/" + catalogModelID(t, f).String() + "/suppliers"
	supplier := managedCreate[domain.Company](t, f.app, f.token, "/api/v1/vendor-management/companies", map[string]any{
		"name": "Second supply partner", "type": domain.CompanySupplier,
	})
	supplierPath := "/vendor-management/companies/" + supplier.ID.String() + "/supply-models"
	created := receivingOK[[]domain.SupplierDeviceModel](t, f.app, "POST", modelPath, f.token, map[string]any{
		"supplier_ids": []uuid.UUID{f.order.SupplierID, supplier.ID, supplier.ID},
	})
	if len(created) != 2 {
		t.Fatalf("expected two distinct suppliers, got %+v", created)
	}
	relation := created[1]
	otherSide := receivingOK[domain.AssetRows[domain.SupplyModelView]](t, f.app, "GET", supplierPath, f.token, nil)
	if otherSide.Total != 1 || len(otherSide.Items) != 1 || otherSide.Items[0].ID != relation.ID || otherSide.Items[0].DeviceModelName != "Server A" {
		t.Fatalf("reverse lookup did not return the same relation: %+v", otherSide)
	}
	otherSupplierPath := "/vendor-management/companies/" + f.order.SupplierID.String() + "/supply-models"
	cross := receivingRequest(t, f.app, "PATCH", otherSupplierPath+"/"+relation.ID.String(), f.token, "", map[string]any{"expected_version": relation.Version, "status": 2})
	expectCode(t, cross, 404, response.CodeManagedNotFound)

	draft := receivingOK[domain.ArrivalOrder](t, f.app, "POST", "/arrival-orders", f.token, map[string]any{"name": "Supply draft", "supplier_id": supplier.ID})
	orderPath := "/arrival-orders/" + draft.ID.String()
	options := func(total int64) {
		t.Helper()
		page := receivingOK[domain.AssetRows[domain.CatalogModel]](t, f.app, "GET", orderPath+"/selectable-device-models", f.token, nil)
		if page.Total != total {
			t.Fatalf("expected %d selectable models, got %+v", total, page)
		}
	}
	options(1)
	lineInput := map[string]any{"expected_version": draft.Version, "device_model_revision_id": f.deviceRev, "planned_quantity": 1, "configuration_source": "model"}
	line := receivingOK[struct {
		Line         domain.ArrivalLine `json:"line"`
		OrderVersion int64              `json:"order_version"`
	}](t, f.app, "POST", orderPath+"/lines", f.token, lineInput)

	line.OrderVersion = uploadTestContract(t, f.app, f.token, draft.ID, line.OrderVersion)
	relation = receivingOK[domain.SupplierDeviceModel](t, f.app, "PATCH", supplierPath+"/"+relation.ID.String(), f.token, map[string]any{"expected_version": relation.Version, "status": 2})
	options(0)
	lineInput["expected_version"] = line.OrderVersion
	for _, command := range []struct {
		path string
		body any
	}{
		{orderPath + "/lines", lineInput},
		{orderPath + "/open", testPrices(line.OrderVersion, line.Line.ID)},
	} {
		result := receivingRequest(t, f.app, "POST", command.path, f.token, uuid.NewString(), command.body)
		expectCode(t, result, 409, response.CodeResourceConflict)
		conflict := decode[domain.ReceivingError](t, result.Data)
		if conflict.Reason != "SUPPLY_MODEL_UNAVAILABLE" || len(conflict.SupplyConflicts) != 1 ||
			(command.path == orderPath+"/open" && conflict.SupplyConflicts[0].LineNo != line.Line.LineNo) {
			t.Fatalf("unexpected conflict: %+v", conflict)
		}
	}

	third := managedCreate[domain.Company](t, f.app, f.token, "/api/v1/vendor-management/companies", map[string]any{
		"name": "Supplier without a catalog", "type": domain.CompanySupplier,
	})
	swap := receivingRequest(t, f.app, "PUT", orderPath, f.token, "", map[string]any{
		"expected_version": line.OrderVersion, "data": map[string]any{"name": draft.Name, "supplier_id": third.ID},
	})
	expectCode(t, swap, 409, response.CodeResourceConflict)
	current := receivingOK[domain.ArrivalOrder](t, f.app, "GET", orderPath, f.token, nil)
	if current.SupplierID != supplier.ID || current.Version != line.OrderVersion {
		t.Fatalf("rejected supplier change modified the draft: %+v", current)
	}

	relation = receivingOK[domain.SupplierDeviceModel](t, f.app, "PATCH", modelPath+"/"+relation.ID.String(), f.token, map[string]any{"expected_version": relation.Version, "status": 1})
	options(1)

	// If opening wins, the order is frozen before the supply relation is disabled.
	// If disabling wins, opening must leave the draft intact.
	start := make(chan struct{})
	var commands sync.WaitGroup
	var opened, disabled apiResult
	commands.Go(func() {
		<-start
		opened = receivingRequest(t, f.app, "POST", orderPath+"/open", f.token, uuid.NewString(), testPrices(line.OrderVersion, line.Line.ID))
	})
	commands.Go(func() {
		<-start
		disabled = receivingRequest(t, f.app, "PATCH", supplierPath+"/"+relation.ID.String(), f.token, "", map[string]any{"expected_version": relation.Version, "status": 2})
	})
	close(start)
	commands.Wait()
	expectCode(t, disabled, 200, response.CodeSuccess)
	current = receivingOK[domain.ArrivalOrder](t, f.app, "GET", orderPath, f.token, nil)
	switch opened.Status {
	case 200:
		if current.State != "open" || current.Version != line.OrderVersion+1 {
			t.Fatalf("successful open did not freeze the order: %+v", current)
		}
	case 409:
		conflict := decode[domain.ReceivingError](t, opened.Data)
		if conflict.Reason != "SUPPLY_MODEL_UNAVAILABLE" || current.State != "draft" || current.Version != line.OrderVersion {
			t.Fatalf("rejected open modified the draft or returned a different conflict: %+v %+v", current, conflict)
		}
	default:
		t.Fatalf("unexpected open result: %+v", opened)
	}

	original := created[0]
	receivingOK[domain.SupplierDeviceModel](t, f.app, "PATCH", modelPath+"/"+original.ID.String(), f.token, map[string]any{"expected_version": original.Version, "status": 2})
	rec, _ := f.draft(t, "SUPPLY-ALREADY-OPEN")
	result := receivingOK[domain.ReceiptResult](t, f.app, "POST", "/receipts/"+rec.ID.String()+"/complete", f.token, map[string]any{"expected_version": rec.Version})
	if result.AcceptedDeviceCount != 1 {
		t.Fatalf("existing order could not complete: %+v", result)
	}
}

func catalogModelID(t *testing.T, f receivingFixture) uuid.UUID {
	t.Helper()
	var rev domain.CatalogRevision
	if err := f.container.DB.WithContext(t.Context()).First(&rev, "id = ?", f.deviceRev).Error; err != nil {
		t.Fatal(err)
	}
	return rev.ModelID
}
