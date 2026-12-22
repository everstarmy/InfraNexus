package bootstrap

import (
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"infranexus/internal/core/response"
	"infranexus/internal/domain"
)

func TestPortBackfill(t *testing.T) {
	f := newReceivingFixture(t, 1)
	rec, _ := f.draft(t, "LEGACY-PORT-01")
	receivingOK[domain.ReceiptResult](t, f.app, "POST", "/receipts/"+rec.ID.String()+"/complete", f.token, map[string]any{"expected_version": rec.Version})
	db := f.container.DB
	var d domain.AssetDevice
	if err := db.First(&d).Error; err != nil {
		t.Fatal(err)
	}
	root := "/model-management/device-models/" + catalogModelID(t, f).String() + "/revisions"
	draft := receivingOK[domain.CatalogRevision](t, f.app, "POST", root, f.token, map[string]any{})
	path := root + "/" + draft.ID.String()
	tmpl := domain.PortTemplate{Name: "QSFP0", Protocol: "FC", Connector: "QSFP", SpeedMbps: 32000, Channels: []domain.PortChannel{{Number: "48"}, {Number: "49", Index: new(0)}, {Number: "50"}, {Number: "51"}}}
	saved := receivingOK[domain.CatalogRevision](t, f.app, "PUT", path, f.token, map[string]any{"expected_version": draft.Version, "data": map[string]any{"port_templates": []domain.PortTemplate{tmpl}, "standard_components": []any{}}})
	published := receivingOK[domain.CatalogRevision](t, f.app, "POST", path+"/publish", f.token, map[string]any{"expected_version": saved.Version})
	url := "/assets/devices/" + d.ID.String() + "/ports"
	list := func() []domain.DevicePort {
		return receivingOK[[]domain.DevicePort](t, f.app, "GET", url, f.token, nil)
	}
	type preview struct {
		CreateCount   int    `json:"create_count"`
		ExistingCount int    `json:"existing_count"`
		UnknownCount  int    `json:"unknown_count"`
		Hash          string `json:"preview_hash"`
	}
	plan := func(in any) preview { return receivingOK[preview](t, f.app, "POST", url+"/preview", f.token, in) }
	if p := plan(map[string]any{}); p.CreateCount != 0 || p.UnknownCount != 1 || len(list()) != 0 {
		t.Fatalf("legacy version auto-selected: %+v", p)
	}
	body := map[string]any{"selections": []map[string]any{{"host_id": d.ID, "revision_id": published.ID}}}
	p := plan(body)
	if p.CreateCount != 1 || len(list()) != 0 || p.Hash == "" {
		t.Fatalf("invalid preview: %+v", p)
	}
	body["preview_hash"] = "stale"
	submit := func(key string) apiResult {
		return receivingRequest(t, f.app, "POST", url+"/backfill", f.token, key, body)
	}
	expectCode(t, submit(uuid.NewString()), 409, response.CodeResourceConflict)
	body["preview_hash"] = p.Hash
	role := managedCreate[domain.Role](t, f.app, f.token, "/api/v1/roles", map[string]any{"code": "port-reader", "name": "Port reader"})
	ids := permissionIDs(t, f.container, domain.APIPermissionCode("GET", "/api/v1/assets/devices/:id/ports"))
	expectCode(t, assignRolePermissions(t, f.app, f.token, role.ID, ids), 200, response.CodeSuccess)
	createLocalUser(t, f.app, f.token, "port-reader", map[string]any{"role_ids": []uuid.UUID{role.ID}})
	reader := tokenFor(t, f.app, "port-reader", "Str0ng!pass")
	expectCode(t, receivingRequest(t, f.app, "GET", url, reader, "", nil), 200, response.CodeSuccess)
	for _, op := range []string{"/preview", "/backfill"} {
		expectCode(t, receivingRequest(t, f.app, "POST", url+op, reader, uuid.NewString(), body), 403, response.CodePermissionDenied)
	}
	var wg sync.WaitGroup
	keys := [2]string{uuid.NewString(), uuid.NewString()}
	var outcomes [2]apiResult
	for i := range keys {
		wg.Go(func() { outcomes[i] = submit(keys[i]) })
	}
	wg.Wait()
	winner := 0
	if outcomes[1].Status == 200 {
		winner = 1
	}
	expectCode(t, outcomes[winner], 200, response.CodeSuccess)
	expectCode(t, outcomes[1-winner], 409, response.CodeResourceConflict)
	expectCode(t, submit(keys[winner]), 200, response.CodeSuccess)
	rows := list()
	if len(rows) != 1 || len(rows[0].Terminations) != 4 || rows[0].Terminations[0].PortIndex != nil || rows[0].Terminations[1].PortIndex == nil || *rows[0].Terminations[1].PortIndex != 0 {
		t.Fatalf("unexpected ports: %+v", rows)
	}
	t.Run("ledger", func(t *testing.T) { checkPortLedger(t, f, reader, rows[0]) })
	next := plan(map[string]any{})
	if next.CreateCount != 0 || next.ExistingCount != 1 {
		t.Fatalf("second plan: %+v", next)
	}
	body = map[string]any{"preview_hash": next.Hash}
	expectCode(t, submit(uuid.NewString()), 200, response.CodeSuccess)
	if after := list(); len(after) != 1 || after[0].ID != rows[0].ID || after[0].Terminations[3].ID != rows[0].Terminations[3].ID {
		t.Fatal("port identities changed")
	}
	if err := db.First(&d, "id=?", d.ID).Error; err != nil || d.DeviceModelRevisionID != f.deviceRev {
		t.Fatal("receipt revision changed")
	}
	duplicate := rows[0]
	duplicate.ID = uuid.New()
	duplicate.PortName = "qsfp0"
	duplicate.ValidUntil = new(duplicate.ValidFrom.Add(time.Hour))
	if err := db.Create(&duplicate).Error; err == nil {
		t.Fatal("accepted overlapping history")
	}
	duplicate.ValidUntil = new(duplicate.ValidFrom)
	duplicate.ValidFrom = duplicate.ValidFrom.Add(-time.Hour)
	if err := db.Create(&duplicate).Error; err != nil {
		t.Fatalf("adjacent periods: %v", err)
	}
}

func TestReceiptPortGeneration(t *testing.T) {
	f := receivingFixtureForKind(t, "hba", 1)
	rec, item := f.draft(t, "PORT-HBA-01")
	db := f.container.DB
	var parts []domain.ReceiptComponent
	if err := db.Where("receipt_item_id=?", item.ID).Find(&parts).Error; err != nil || len(parts) != 16 {
		t.Fatalf("parts: %v (%d)", err, len(parts))
	}
	for i, slot := range []string{"PCI-1", "SLOT-03", "BLADE 3"} {
		if err := db.Model(&parts[i]).Update("slot_key", slot).Error; err != nil {
			t.Fatal(err)
		}
	}
	path := "/receipts/" + rec.ID.String() + "/complete"
	body := map[string]any{"expected_version": rec.Version}
	// A failure on the final child insert must roll back the entire receipt.
	if err := db.Exec("ALTER TABLE cab_termination ADD CONSTRAINT test_failure CHECK(channel=0)").Error; err != nil {
		t.Fatal(err)
	}
	key := uuid.NewString()
	expectCode(t, receivingRequest(t, f.app, "POST", path, f.token, key, body), 409, response.CodeResourceConflict)
	for _, table := range []string{"ast_device", "cab_device_port", "cab_termination"} {
		var count int64
		if err := db.Table(table).Count(&count).Error; err != nil || count != 0 {
			t.Fatalf("%s after rollback: %d %v", table, count, err)
		}
	}
	if err := db.Exec("ALTER TABLE cab_termination DROP CONSTRAINT test_failure").Error; err != nil {
		t.Fatal(err)
	}
	for range 2 {
		expectCode(t, receivingRequest(t, f.app, "POST", path, f.token, key, body), 200, response.CodeSuccess)
	}
	var d domain.AssetDevice
	if err := db.First(&d).Error; err != nil {
		t.Fatal(err)
	}
	url := "/assets/devices/" + d.ID.String() + "/ports"
	rows := receivingOK[[]domain.DevicePort](t, f.app, "GET", url, f.token, nil)
	if len(rows) != 3 {
		t.Fatalf("expected one chassis and two HBA ports: %+v", rows)
	}
	for _, p := range rows {
		if p.ID == uuid.Nil || len(p.Terminations) != 1 || p.Terminations[0].ID == uuid.Nil {
			t.Fatal("missing identity")
		}
		if p.PartItemID == nil {
			if p.PortName != "MGMT" || *p.DeviceRevisionID != f.deviceRev {
				t.Fatal("incorrect fixed port")
			}
		} else if *p.SlotKey != "PCI-1" || *p.PartRevisionID != f.partRev || p.AllocationID == nil {
			t.Fatal("unresolved allocation linked")
		}
	}
	plan := receivingOK[struct {
		Existing  int `json:"existing_count"`
		Missing   int `json:"create_count"`
		Conflicts int `json:"conflict_count"`
		Unknown   int `json:"unknown_count"`
	}](t, f.app, "POST", url+"/preview", f.token, map[string]any{})
	if plan.Existing != 3 || plan.Missing != 0 || plan.Conflicts != 2 || plan.Unknown != 13 {
		t.Fatalf("unexpected plan: %+v", plan)
	}
}

func checkPortLedger(t *testing.T, f receivingFixture, reader string, p domain.DevicePort) {
	const path = "/assets/ports"
	expectCode(t, receivingRequest(t, f.app, "GET", path+"/"+uuid.NewString(), f.token, "", nil), 404, response.CodeManagedNotFound)
	get := func(s string) domain.AssetRows[domain.PortLedgerRow] {
		return receivingOK[domain.AssetRows[domain.PortLedgerRow]](t, f.app, "GET", path+s, f.token, nil)
	}
	page := get("/export?page_size=1&page=2")
	if page.Total != 4 || len(page.Items) != 1 || page.Items[0].Channel != 2 || page.Items[0].LinkState != "unknown" {
		t.Fatalf("page %+v", page)
	}
	expectCode(t, receivingRequest(t, f.app, "GET", path+"/export", reader, "", nil), 403, response.CodePermissionDenied)
	expectCode(t, receivingRequest(t, f.app, "POST", path+"/import", reader, uuid.NewString(), map[string]any{}), 403, response.CodePermissionDenied)
	makeRow := func(i int) map[string]any {
		return map[string]any{"device_id": p.DeviceID, "port_id": p.ID, "termination_id": p.Terminations[i].ID, "number": p.Terminations[i].Number, "expected_version": 0, "source": "inventory", "observed_at": time.Now().Add(-time.Minute), "wwpn": "10:00:00:00:00:12:ab:cd", "mac": "00-11-22-AA-BB-CC", "module_sn": "Optic-89", "link_state": "down", "license_state": "licensed", "occupancy": "occupied", "reservation": "unknown"}
	}
	post := func(key string, items ...map[string]any) apiResult {
		return receivingRequest(t, f.app, "POST", path+"/import", f.token, key, map[string]any{"items": items})
	}
	a, b := makeRow(0), makeRow(1)
	b["mac"] = "bad"
	if res := post(uuid.NewString(), a, b); res.Status != 400 || get("?search=optic").Total != 0 {
		t.Fatal("partial import")
	}
	if post(uuid.NewString(), a, a).Status != 400 {
		t.Fatal("duplicate accepted")
	}
	key := uuid.NewString()
	for range 2 {
		expectCode(t, post(key, a), 200, response.CodeSuccess)
	}
	expectCode(t, post(uuid.NewString(), a), 409, response.CodeResourceConflict)
	for _, s := range []string{"10:00:00:00:00:12:ab:cd", "001122aabbcc", "optic-89"} {
		rows := get("?search=" + s)
		if rows.Total != 1 || rows.Items[0].Version != 1 || rows.Items[0].Occupancy != "occupied" || rows.Items[0].Reservation != "unknown" {
			t.Fatalf("search %s %+v", s, rows)
		}
	}
	for _, s := range []string{"QSFP0", p.DeviceID.String(), page.Items[0].SerialNumber} {
		if get("?search="+s).Total != 4 {
			t.Fatal(s)
		}
	}
	a["expected_version"] = 1
	a["observed_at"] = time.Now().Add(-time.Hour)
	expectCode(t, post(uuid.NewString(), a), 409, response.CodeResourceConflict)
	a["observed_at"] = time.Now().Add(-time.Second)
	a["module_sn"] = "New-SN"
	expectCode(t, post(uuid.NewString(), a), 200, response.CodeSuccess)
	detail := receivingOK[[]domain.PortLedgerRow](t, f.app, "GET", path+"/"+p.ID.String(), f.token, nil)
	if len(detail) != 4 || detail[0].LocationPath == "" || detail[0].Version != 2 || detail[0].ModuleSN != "New-SN" || detail[1].Version != 0 || get("?search=optic-89").Total != 0 {
		t.Fatal("stale details")
	}
}
