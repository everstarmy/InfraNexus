package bootstrap

import (
	"testing"

	"github.com/google/uuid"

	"infranexus/internal/core/response"
	"infranexus/internal/domain"
)

func TestReceivingDeviceRevisionOptions(t *testing.T) {
	f := newReceivingFixture(t, 2)
	for _, table := range []string{"ast_model_slot_template", "ast_model_port_template"} {
		if f.container.DB.Migrator().HasTable(table) {
			t.Fatalf("fresh migration created obsolete template table %s", table)
		}
	}
	var original domain.CatalogRevision
	if err := f.container.DB.First(&original, "id = ?", f.deviceRev).Error; err != nil {
		t.Fatal(err)
	}
	root := "/model-management/device-models/" + original.ModelID.String() + "/revisions"
	originalPath := root + "/" + original.ID.String()
	draft := receivingOK[domain.CatalogRevision](t, f.app, "POST", root, f.token, map[string]any{"from_revision_id": original.ID})
	draftPath := root + "/" + draft.ID.String()
	expectCode(t, receivingRequest(t, f.app, "PUT", draftPath, f.token, "", map[string]any{
		"expected_version": draft.Version,
		"data":             map[string]any{"slots": []any{}, "ports": []any{}},
	}), 400, response.CodeParamInvalid)
	draft = receivingOK[domain.CatalogRevision](t, f.app, "PUT", draftPath, f.token, map[string]any{
		"expected_version": draft.Version,
		"data": map[string]any{
			"name": "512 GB 配置", "description": "内存配置说明",
			"standard_components": []any{map[string]any{"part_model_revision_id": f.partRev, "quantity": 1}},
		},
	})
	draft = receivingOK[domain.CatalogRevision](t, f.app, "POST", draftPath+"/publish", f.token, map[string]any{"expected_version": draft.Version})

	type revisionRow struct {
		domain.CatalogRevision
		StandardComponents []domain.ModelComponent `json:"standard_components"`
	}
	options := func() response.PageData[revisionRow] {
		return receivingOK[response.PageData[revisionRow]](t, f.app, "GET", root+"?selectable=true", f.token, nil)
	}
	if page := options(); page.Total != 2 || page.Items[0].Name != "512 GB 配置" || page.Items[0].Description != "内存配置说明" || len(page.Items[0].StandardComponents) != 1 {
		t.Fatalf("unexpected selectable versions: %+v", page)
	}
	type candidate struct {
		PartModelRevisionID uuid.UUID `json:"part_model_revision_id"`
	}
	candidates := receivingOK[response.PageData[candidate]](t, f.app, "GET", draftPath+"/compatible-components?kind=memory&search=mem32", f.token, nil)
	if candidates.Total != 1 || len(candidates.Items) != 1 || candidates.Items[0].PartModelRevisionID != f.partRev {
		t.Fatalf("unexpected compatibility candidates: %+v", candidates)
	}
	modelPath := "/model-management/device-models/" + original.ModelID.String()
	model := receivingOK[domain.CatalogModel](t, f.app, "GET", modelPath, f.token, nil)
	if model.PhysicalSpec == nil || model.PhysicalSpec.Data().MountingType != "rack" {
		t.Fatalf("model has no physical specification: %+v", model)
	}
	expectCode(t, receivingRequest(t, f.app, "PUT", modelPath+"/physical-spec", f.token, "", map[string]any{
		"expected_version": model.Version,
		"data":             map[string]any{"mounting_type": "standalone", "spec": map[string]any{"schema_version": 1}},
	}), 409, response.CodeResourceConflict)
	if err := f.container.DB.Model(&domain.CatalogModel{}).Where("id = ?", model.ID).Update("physical_spec", nil).Error; err == nil {
		t.Fatal("database allowed changing the physical spec after publication")
	}

	part := receivingOK[domain.CatalogModel](t, f.app, "POST", "/model-management/component-models", f.token, map[string]any{
		"manufacturer_id": model.ManufacturerID, "part_no": "MEM64", "name": "64GB memory", "kind": "memory",
	})
	partPath := "/model-management/component-models/" + part.ID.String() + "/revisions"
	partRev := receivingOK[domain.CatalogRevision](t, f.app, "POST", partPath, f.token, map[string]any{})
	partRev = receivingOK[domain.CatalogRevision](t, f.app, "PUT", partPath+"/"+partRev.ID.String(), f.token, map[string]any{
		"expected_version": partRev.Version,
		"data": map[string]any{"tracking_mode": "individual", "unit": "piece", "spec": map[string]any{
			"schema_version": 1, "capacity_bytes": 68719476736, "memory_generation": "DDR5", "speed_mt_s": 4800,
		}},
	})
	partRev = receivingOK[domain.CatalogRevision](t, f.app, "POST", partPath+"/"+partRev.ID.String()+"/publish", f.token, map[string]any{"expected_version": partRev.Version})
	compat := map[string]any{"part_model_revision_id": partRev.ID, "evidence_note": "verified after both configurations were published"}
	receivingOK[domain.ModelCompatibility](t, f.app, "POST", modelPath+"/compatibilities", f.token, compat)
	expectCode(t, receivingRequest(t, f.app, "POST", modelPath+"/compatibilities", f.token, uuid.NewString(), compat), 409, response.CodeResourceConflict)

	for _, path := range []string{originalPath, draftPath} {
		page := receivingOK[response.PageData[candidate]](t, f.app, "GET", path+"/compatible-components?search=mem64", f.token, nil)
		if page.Total != 1 || len(page.Items) != 1 || page.Items[0].PartModelRevisionID != partRev.ID {
			t.Fatalf("published configuration did not inherit new compatibility: %+v", page)
		}
	}
	type orderLine struct {
		domain.ArrivalLine
		ExpectedComponents []domain.ArrivalComponent `json:"expected_components"`
	}
	lines := receivingOK[response.PageData[orderLine]](t, f.app, "GET", "/arrival-orders/"+f.order.ID.String()+"/lines", f.token, nil)
	if len(lines.Items) != 1 || len(lines.Items[0].ExpectedComponents) != 1 ||
		lines.Items[0].ExpectedComponents[0].PartModelRevisionID != f.partRev || lines.Items[0].ExpectedComponents[0].Quantity != 16 {
		t.Fatalf("adding compatibility changed the existing order plan: %+v", lines)
	}
	disabled := receivingOK[domain.CatalogRevision](t, f.app, "PATCH", originalPath+"/status", f.token, map[string]any{"expected_version": original.Version, "status": 2})
	if page := options(); disabled.Status != 2 || page.Total != 1 || page.Items[0].ID != draft.ID {
		t.Fatalf("disabled revision still selectable: %+v", page)
	}
	type modelSummary struct {
		PublishedRevisionCount int `json:"published_revision_count"`
		ActiveRevisionCount    int `json:"active_revision_count"`
	}
	summary := receivingOK[modelSummary](t, f.app, "GET", modelPath, f.token, nil)
	if summary.PublishedRevisionCount != 2 || summary.ActiveRevisionCount != 1 {
		t.Fatalf("unexpected device configuration counts when one disabled: %+v", summary)
	}
	freeOrder := receivingOK[domain.ArrivalOrder](t, f.app, "POST", "/arrival-orders", f.token, map[string]any{"name": "New order", "supplier_id": f.order.SupplierID})
	res := receivingRequest(t, f.app, "POST", "/arrival-orders/"+freeOrder.ID.String()+"/lines", f.token, uuid.NewString(), map[string]any{
		"expected_version": freeOrder.Version, "device_model_revision_id": original.ID, "planned_quantity": 1, "configuration_source": "model",
	})
	expectCode(t, res, 409, response.CodeResourceConflict)
	if err := f.container.DB.Model(&domain.CatalogRevision{}).Where("id = ?", original.ID).Update("name", "不能修改").Error; err == nil {
		t.Fatal("database allowed changing the published configuration name")
	}
	rec, _ := f.draft(t, "RETIRED-VERSION")
	result := receivingOK[domain.ReceiptResult](t, f.app, "POST", "/receipts/"+rec.ID.String()+"/complete", f.token, map[string]any{"expected_version": rec.Version})
	if result.AcceptedDeviceCount != 1 {
		t.Fatalf("existing order could not complete: %+v", result)
	}
	receivingOK[domain.CatalogRevision](t, f.app, "PATCH", originalPath+"/status", f.token, map[string]any{"expected_version": disabled.Version, "status": 1})
	if page := options(); page.Total != 2 {
		t.Fatalf("re-enabled revision missing: %+v", page)
	}

	draftOnlyPart := receivingOK[domain.CatalogModel](t, f.app, "POST", "/model-management/component-models", f.token, map[string]any{
		"manufacturer_id": model.ManufacturerID, "part_no": "CPU-DRAFT", "name": "Draft CPU", "kind": "cpu",
	})
	receivingOK[domain.CatalogRevision](t, f.app, "POST", "/model-management/component-models/"+draftOnlyPart.ID.String()+"/revisions", f.token, map[string]any{})
	type componentModelRow struct {
		domain.CatalogModel
		LatestPublishedRevision *domain.CatalogRevision `json:"latest_published_revision"`
	}
	selectableParts := receivingOK[response.PageData[componentModelRow]](t, f.app, "GET", "/model-management/component-models?selectable=true", f.token, nil)
	if selectableParts.Total != 2 {
		t.Fatalf("expected 2 selectable component models, got %+v", selectableParts)
	}
	for _, item := range selectableParts.Items {
		if item.ID == draftOnlyPart.ID || item.LatestPublishedRevision == nil {
			t.Fatalf("unexpected non-published component model in selectable list: %+v", item)
		}
	}
	filteredParts := receivingOK[response.PageData[componentModelRow]](t, f.app, "GET", "/model-management/component-models?selectable=true&kind=memory&search=mem64", f.token, nil)
	if filteredParts.Total != 1 || len(filteredParts.Items) != 1 || filteredParts.Items[0].ID != part.ID {
		t.Fatalf("unexpected filtered selectable component models: %+v", filteredParts)
	}
	expectCode(t, receivingRequest(t, f.app, "GET", "/model-management/component-models?selectable=maybe", f.token, "", nil), 400, response.CodeParamInvalid)
}
