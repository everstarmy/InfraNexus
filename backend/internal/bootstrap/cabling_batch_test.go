package bootstrap

import (
	"github.com/google/uuid"
	"infranexus/internal/core/response"
	"infranexus/internal/domain"
	"strings"
	"testing"
)

type cableBatchResponse struct {
	Ready bool   `json:"ready"`
	Hash  string `json:"hash"`
	Rows  []struct {
		Error string          `json:"error"`
		Work  *domain.CabWork `json:"work"`
	} `json:"rows"`
}

func testCableBatch(t *testing.T, f mountFixture, room uuid.UUID, start, free domain.CabFace, end domain.CabEnd) {
	const root = "/assets/cabling/"
	query := map[string]any{"face_id": start.ID, "channels": 2, "connector": "LC-DUPLEX", "media": "OM4"}
	type routes struct {
		Items []struct {
			Paths []domain.CabTrace `json:"paths"`
		} `json:"items"`
	}
	find := func() routes { return receivingOK[routes](t, f.app, "POST", root+"paths/preview", f.token, query) }
	if r := find(); len(r.Items) != 1 || len(r.Items[0].Paths) != 2 {
		t.Fatalf("missing path %+v", r)
	}
	// A manual reservation must suppress the whole pair until superseded.
	record := func(version int, reservation string) {
		t.Helper()
		err := f.container.DB.Exec(`INSERT INTO cab_port_record
 (id,termination_id,version,wwpn,mac,module_sn,link_state,license_state,occupancy,reservation,source,observed_at,recorded_at,recorded_by)
 VALUES(gen_random_uuid(),?,?,'','','','up','licensed','free',?,'现场核对',clock_timestamp(),clock_timestamp(),(SELECT id FROM users ORDER BY id LIMIT 1))`,
			start.ID, version, reservation).Error
		if err != nil {
			t.Fatal(err)
		}
	}
	record(1, "reserved")
	if len(find().Items) != 0 {
		t.Fatal("manually reserved route offered")
	}
	record(2, "unreserved")
	if len(find().Items) != 1 {
		t.Fatal("old reservation still blocks route")
	}
	query["destination"] = "missing-destination"
	if len(find().Items) != 0 {
		t.Fatal("ignored destination")
	}
	row := func(c ...string) map[string]any { return map[string]any{"cells": c} }
	check := func(path string, rows ...any) cableBatchResponse {
		return receivingOK[cableBatchResponse](t, f.app, "POST", root+path+"/preview", f.token, map[string]any{"rows": rows})
	}
	a := row("odf", "Batch-F", "光架", room.String(), "", "1", "2", "LC")
	b := row("patch", "Batch-C", "OS2", "2", "2", "LC-DUPLEX", "LC-DUPLEX", "straight")
	if r := check("batch", a, b, b); r.Ready || r.Rows[2].Error == "" {
		t.Fatal("duplicate accepted")
	}
	preview := check("batch", a, b)
	if !preview.Ready {
		t.Fatalf("preview %+v", preview)
	}
	body := map[string]any{"rows": []any{a, b}, "hash": preview.Hash}
	key := uuid.NewString()
	commit := func() apiResult { return receivingRequest(t, f.app, "POST", root+"batch/import", f.token, key, body) }
	db := f.container.DB
	if err := db.Exec("ALTER TABLE cab_cable ADD CONSTRAINT batch_fault CHECK(code<>'Batch-C') NOT VALID").Error; err != nil {
		t.Fatal(err)
	}
	if commit().Status == 200 {
		t.Fatal("fault ignored")
	}
	var n int64
	if err := db.Table("cab_odf_frame").Where("code=?", "Batch-F").Count(&n).Error; err != nil || n != 0 {
		t.Fatal("partial import")
	}
	if err := db.Exec("ALTER TABLE cab_cable DROP CONSTRAINT batch_fault").Error; err != nil {
		t.Fatal(err)
	}
	for range 2 {
		expectCode(t, commit(), 200, response.CodeSuccess)
	}
	key = uuid.NewString()
	expectCode(t, commit(), 409, response.CodeResourceConflict)
	if check("batch", a).Ready {
		t.Fatal("existing frame accepted")
	}
	wire := row("move", "INX1:E:"+end.ID.String(), "INX1:F:"+free.ID.String())
	if r := check("wiring", wire); !r.Ready || r.Rows[0].Work == nil || r.Rows[0].Work.EndID != end.ID {
		t.Fatalf("invalid plan %+v", r)
	}
	if r := check("wiring", wire, row("connect", "Batch-C / B1", free.Label)); r.Ready || r.Rows[1].Error == "" {
		t.Fatal("shared socket")
	}
}

// The physical work order must not infer any disconnection from a rack change.
func retainCabling(t *testing.T, f mountFixture, device uuid.UUID) func(domain.MountOrder) {
	t.Helper()
	const root = "/assets/cabling/"
	socket := uuid.New()
	db := f.container.DB
	if err := db.Exec(`WITH p AS (
 INSERT INTO cab_device_port(id,device_id,device_revision_id,port_name,protocol,connector_type,speed_bps,valid_from,created_by)
 SELECT gen_random_uuid(),id,device_model_revision_id,'TEST-FC','FC','LC',32000000000,clock_timestamp(),(SELECT id FROM users ORDER BY id LIMIT 1) FROM ast_device WHERE id=? RETURNING id)
 INSERT INTO cab_termination(id,device_port_id,side,channel,number) SELECT ?,id,'device',1,'1' FROM p`, device, socket).Error; err != nil {
		t.Fatal(err)
	}
	var room uuid.UUID
	if err := db.Raw("SELECT parent FROM dc_location WHERE uid=?", f.racks[0]).Row().Scan(&room); err != nil {
		t.Fatal(err)
	}
	frame := receivingOK[domain.CabFrame](t, f.app, "POST", root+"frames", f.token, domain.CabFrameInput{Code: "KEEP", Name: "配线", Kind: "odf", RoomID: room, Trays: 1, PortsPerTray: 2, Connector: "LC"})
	faces := receivingOK[domain.AssetRows[domain.CabFace]](t, f.app, "GET", root+"faces?frame_id="+frame.ID.String(), f.token, nil).Items
	wire := func(kind string, a, b uuid.UUID) {
		line := receivingOK[domain.CabCable](t, f.app, "POST", root+"cables", f.token, domain.CabCableInput{Code: kind, Kind: kind, ConnectorA: "LC", ConnectorB: "LC", CoreCount: 1, LengthM: 1, Media: "OS2", Polarity: "straight"})
		ends := receivingOK[domain.AssetRows[domain.CabEnd]](t, f.app, "GET", root+"ends?cable_id="+line.ID.String(), f.token, nil).Items
		for i, id := range []uuid.UUID{a, b} {
			receivingOK[map[string]any](t, f.app, "POST", root+"ends/"+ends[i].ID.String()+"/connect", f.token, map[string]any{"termination_id": id, "expected_version": 1, "evidence": "模拟现场"})
		}
	}
	wire("patch", socket, faces[0].ID)
	wire("trunk", faces[1].ID, faces[3].ID)
	return func(o domain.MountOrder) {
		found := false
		for _, task := range f.detail(t, o).Preview.Tasks {
			for _, s := range task.SummaryLines {
				if strings.Contains(s, "TEST-FC") {
					found = true
				}
			}
		}
		if !found {
			t.Fatal("missing wiring reminder")
		}
		var n int64
		if err := db.Table("cab_connection").Where("disconnected_at IS NULL").Count(&n).Error; err != nil || n != 4 {
			t.Fatal("lost physical wiring")
		}
	}
}
