package bootstrap

import (
	"testing"

	"github.com/google/uuid"
	"infranexus/internal/core/response"
	"infranexus/internal/domain"
)

func verifyBatchContractLinks(t *testing.T, f mountFixture, devices []uuid.UUID, latest, older uuid.UUID) {
	t.Helper()
	input := func(kind string, ids []uuid.UUID) map[string]any {
		return map[string]any{"category": kind, "device_ids": ids}
	}
	path := func(id uuid.UUID) string { return "/assets/device-contracts/" + id.String() + "/link" }
	link := func(id uuid.UUID, kind string, linked, existing int) {
		t.Helper()
		result := receivingOK[domain.ContractBatchResult](t, f.app, "POST", path(id), f.token, input(kind, devices))
		if result.Linked != linked || result.Existing != existing {
			t.Fatalf("incorrect bulk result: %+v", result)
		}
	}
	// Purchase contracts already attached through receiving must not be written again.
	link(f.order.ID, "purchase", 0, 2)
	expectCode(t, receivingRequest(t, f.app, "POST", path(latest), f.approver, uuid.NewString(), input("maintenance", devices)), 403, response.CodePermissionDenied)
	expectCode(t, receivingRequest(t, f.app, "POST", path(latest), f.token, uuid.NewString(), input("maintenance", []uuid.UUID{devices[1], uuid.New()})), 404, response.CodeManagedNotFound)
	link(latest, "maintenance", 1, 1)
	link(older, "maintenance", 0, 2)
	page := receivingOK[domain.AssetRows[domain.ContractChoice]](t, f.app, "GET", "/assets/device-contracts?search=MA-2", f.token, nil)
	if page.Total != 1 || page.Items[0].ID != latest {
		t.Fatal("cannot find existing maintenance contract")
	}
	draft := receivingOK[domain.ArrivalOrder](t, f.app, "POST", "/arrival-orders", f.token, map[string]any{"name": "补关联采购合同", "supplier_id": f.order.SupplierID})
	root := "/arrival-orders/" + draft.ID.String()
	row := receivingOK[struct {
		Line    domain.ArrivalLine `json:"line"`
		Version int64              `json:"order_version"`
	}](t, f.app, "POST", root+"/lines", f.token, map[string]any{"expected_version": draft.Version, "planned_quantity": 1, "configuration_source": "model", "device_model_revision_id": f.deviceRev})
	version := uploadTestContract(t, f.app, f.token, draft.ID, row.Version)
	receivingOK[domain.ArrivalOrder](t, f.app, "POST", root+"/submit", f.token, testPrices(version, row.Line.ID))
	key := uuid.NewString()
	for range 2 {
		result := receivingRequest(t, f.app, "POST", path(draft.ID), f.token, key, input("purchase", devices))
		expectCode(t, result, 200, response.CodeSuccess)
		if decode[domain.ContractBatchResult](t, result.Data).Linked != 2 {
			t.Fatal("replay changed bulk result")
		}
	}
	link(draft.ID, "purchase", 0, 2)
	for _, id := range devices {
		detail := receivingOK[struct {
			Contracts []domain.DeviceContract `json:"contracts"`
			Warranty  domain.WarrantyTerms    `json:"warranty"`
		}](t, f.app, "GET", "/assets/devices/"+id.String(), f.token, nil)
		var current, added int
		for _, c := range detail.Contracts {
			if c.Current {
				current++
				if c.ID != latest {
					t.Fatal("current contract changed")
				}
			}
			if c.SourceID == draft.ID {
				added++
			}
		}
		if current != 1 || added != 1 || detail.Warranty.ContractNo != "MA-2" {
			t.Fatal("incorrect linked device history")
		}
	}
}

func TestBatchPurchaseContractPeriod(t *testing.T) {
	f := newMountFixture(t, 2, 1)
	draft := receivingOK[domain.ArrivalOrder](t, f.app, "POST", "/arrival-orders", f.token, map[string]any{"name": "采购补签", "supplier_id": f.order.SupplierID})
	root := "/arrival-orders/" + draft.ID.String()
	row := receivingOK[struct {
		Line    domain.ArrivalLine `json:"line"`
		Version int64              `json:"order_version"`
	}](t, f.app, "POST", root+"/lines", f.token, map[string]any{"expected_version": draft.Version, "planned_quantity": 1, "configuration_source": "model", "device_model_revision_id": f.deviceRev})
	version := uploadTestContract(t, f.app, f.token, draft.ID, row.Version, domain.WarrantyTerms{Months: 28})
	submitted := receivingOK[domain.ArrivalOrder](t, f.app, "POST", root+"/submit", f.token, testPrices(version, row.Line.ID))
	ids := []uuid.UUID{f.devices[0].ID, f.devices[1].ID}
	result := receivingOK[domain.ContractBatchResult](t, f.app, "POST", "/assets/device-contracts/"+draft.ID.String()+"/link", f.token, map[string]any{"category": "purchase", "device_ids": ids})
	if result.Linked != 2 {
		t.Fatal("batch did not associate both devices")
	}
	check := func(months int, docs int) {
		t.Helper()
		for _, id := range ids {
			d := receivingOK[struct {
				Warranty  domain.WarrantyTerms    `json:"warranty"`
				Contracts []domain.DeviceContract `json:"contracts"`
			}](t, f.app, "GET", "/assets/devices/"+id.String(), f.token, nil)
			if len(d.Contracts) != docs || !d.Contracts[0].Current || d.Contracts[0].SourceID != draft.ID || d.Warranty.Months != months || d.Warranty.StartDate == nil || d.Warranty.EndDate == nil {
				t.Fatalf("incorrect purchase contract projection: %+v", d)
			}
		}
	}
	check(28, 2)
	uploadTestContract(t, f.app, f.token, draft.ID, submitted.Version, domain.WarrantyTerms{Months: 18})
	check(18, 3)
}
