package bootstrap

import (
	"testing"
	"time"

	"github.com/google/uuid"
	"gorm.io/datatypes"
	"gorm.io/gorm"

	"infranexus/internal/core/response"
	"infranexus/internal/domain"
)

func TestPortTemplateLifecycle(t *testing.T) {
	f := receivingFixtureForKind(t, "optical_module", 1)
	root := "/model-management/device-models/" + catalogModelID(t, f).String() + "/revisions"
	call := func(method, path string, in any) domain.CatalogRevision {
		t.Helper()
		return receivingOK[domain.CatalogRevision](t, f.app, method, path, f.token, in)
	}
	original := root + "/" + f.deviceRev.String()
	draft := call("POST", root, map[string]any{"from_revision_id": f.deviceRev})
	path := root + "/" + draft.ID.String()
	ports := []domain.PortTemplate{{Name: "QSFP0", Protocol: "FC", Connector: "QSFP", SpeedMbps: 32000, Channels: []domain.PortChannel{{Number: "48"}, {Number: "49"}, {Number: "50"}, {Number: "51"}}}}
	update := func(rev domain.CatalogRevision, rows []domain.PortTemplate) map[string]any {
		return map[string]any{"expected_version": rev.Version, "data": map[string]any{"port_templates": rows, "standard_components": []any{}}}
	}
	expectCode(t, receivingRequest(t, f.app, "PUT", path, f.token, uuid.NewString(), update(draft, append(ports, ports[0]))), 400, response.CodeParamInvalid)
	saved := call("PUT", path, update(draft, ports))
	expectCode(t, receivingRequest(t, f.app, "PUT", path, f.token, uuid.NewString(), update(draft, []domain.PortTemplate{})), 409, response.CodeResourceConflict)
	saved = call("PUT", path, map[string]any{"expected_version": saved.Version, "data": map[string]any{"standard_components": []any{}}})
	published := call("POST", path+"/publish", map[string]any{"expected_version": saved.Version})
	if len(published.PortTemplates.Data()) != 1 || len(call("GET", original, nil).PortTemplates.Data()) != 0 {
		t.Fatal("publication changed historical revision or dropped ports")
	}
	expectCode(t, receivingRequest(t, f.app, "PUT", path, f.token, uuid.NewString(), update(published, []domain.PortTemplate{})), 409, response.CodeResourceConflict)
	if err := f.container.DB.Model(&domain.CatalogRevision{}).Where("id = ?", published.ID).Update("port_templates", "[]").Error; err == nil {
		t.Fatal("published template mutation allowed")
	}
	if err := Migrate(f.container.DB); err != nil {
		t.Fatal(err)
	}
	next := call("POST", root, map[string]any{"from_revision_id": published.ID})
	if len(next.PortTemplates.Data()) != 1 {
		t.Fatal("missing copied template")
	}
	cleared := call("PUT", root+"/"+next.ID.String(), update(next, []domain.PortTemplate{}))
	if len(cleared.PortTemplates.Data()) != 0 {
		t.Fatal("clear failed")
	}
	channels := call("GET", path, nil).PortTemplates.Data()[0].Channels
	if len(channels) != 4 || channels[0].Number != "48" || channels[3].Number != "51" || channels[0].Index != nil {
		t.Fatal("unexpected channel mapping")
	}
}

// Use historical rows so a new template cannot silently attach to older equipment.
func TestPortTemplateUpgradeFromV39(t *testing.T) {
	var ids []uuid.UUID
	tables := []string{"ast_device_model", "part_model"}
	container, _, _ := setupTestAppWithMigrationFixture(t, false, func(db *gorm.DB) {
		migrateTestDatabaseThrough(t, db, "20261213_v39_san_ledger")
		actor := domain.User{ID: uuid.New(), Username: "template-author", Password: "test-only"}
		company := domain.Company{ID: uuid.New(), Type: domain.CompanyBoth, Name: "Port supplier", Status: 1, Version: 1}
		for _, r := range []any{&actor, &company} {
			if err := db.Create(r).Error; err != nil {
				t.Fatal(err)
			}
		}
		for _, table := range tables {
			model := domain.CatalogModel{ID: uuid.New(), ManufacturerID: company.ID, Name: "Legacy", NormalizedKey: "legacy", Status: 1}
			if table == "part_model" {
				model.PartNo = "P1"
				model.Kind = "hba"
			} else {
				model.ModelName = "S1"
				model.Category = "server"
				physical := datatypes.NewJSONType(domain.DevicePhysicalSpec{MountingType: "rack", HeightU: new(1), Spec: domain.AssetSpec{SchemaVersion: 1}})
				model.PhysicalSpec = &physical
			}
			if err := db.Table(table).Omit("BrocadeModel").Create(&model).Error; err != nil {
				t.Fatal(err)
			}
			now := time.Now().UTC()
			rev := domain.CatalogRevision{ID: uuid.New(), ModelID: model.ID, RevisionNo: 1, State: "published", PublishedAt: &now, PublishedBy: &actor.ID}
			rev.Spec = datatypes.NewJSONType(domain.AssetSpec{SchemaVersion: 1})
			if table == "part_model" {
				rev.TrackingMode = "individual"
				rev.Unit = "piece"
			}
			if db.Migrator().HasColumn(table+"_revision", "port_templates") {
				t.Fatal("v40 field leaked into historical schema")
			}
			if err := db.Table(table + "_revision").Omit("PortTemplates").Create(&rev).Error; err != nil {
				t.Fatal(err)
			}
			ids = append(ids, rev.ID)
		}
	})
	if err := Migrate(container.DB); err != nil {
		t.Fatal(err)
	}
	for i, table := range tables {
		var rev domain.CatalogRevision
		if err := container.DB.Table(table+"_revision").First(&rev, "id = ?", ids[i]).Error; err != nil {
			t.Fatal(err)
		}
		if rev.State != "published" || rev.PortTemplates.Data() == nil || len(rev.PortTemplates.Data()) != 0 {
			t.Fatalf("%s historical revision changed", table)
		}
	}
}
