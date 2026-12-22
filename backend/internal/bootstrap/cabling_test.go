package bootstrap

import (
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"infranexus/internal/core/response"
	"infranexus/internal/domain"
)

func TestCabling(t *testing.T) {
	f := mountFixtureForKind(t, 2, 1, "hba")
	const root = "/assets/cabling/"
	type result struct {
		ID uuid.UUID `json:"id"`
	}
	post := func(path string, in any) uuid.UUID {
		return receivingOK[result](t, f.app, "POST", root+path, f.token, in).ID
	}
	send := func(path, key string, in any) apiResult {
		return receivingRequest(t, f.app, "POST", root+path, f.token, key, in)
	}
	expectCode(t, receivingRequest(t, f.app, "GET", root+"frames", f.approver, "", nil), 403, response.CodePermissionDenied)
	locs := receivingOK[domain.AssetRows[domain.CabLocation]](t, f.app, "GET", root+"locations", f.token, nil)
	var room uuid.UUID
	for _, l := range locs.Items {
		if l.ID == f.racks[0] && l.RoomID != nil {
			room = *l.RoomID
		}
	}
	if room == uuid.Nil {
		t.Fatal("no rack")
	}
	frame := domain.CabFrameInput{Code: "F-1", Name: "主配线架", Kind: "odf", RoomID: uuid.New(), RackID: &f.racks[0], Trays: 2, PortsPerTray: 3, Connector: "LC-DUPLEX"}
	expectCode(t, send("frames", uuid.NewString(), frame), 400, response.CodeParamInvalid)
	frame.RoomID = room
	fid := post("frames", frame)
	frame.Code = "f-1"
	expectCode(t, send("frames", uuid.NewString(), frame), 409, response.CodeResourceConflict)
	faces := func() []domain.CabFace {
		return receivingOK[domain.AssetRows[domain.CabFace]](t, f.app, "GET", root+"faces?frame_id="+fid.String(), f.token, nil).Items
	}
	ends := func(id uuid.UUID) []domain.CabEnd {
		return receivingOK[domain.AssetRows[domain.CabEnd]](t, f.app, "GET", root+"ends?cable_id="+id.String(), f.token, nil).Items
	}
	rows := faces()
	if len(rows) != 12 || rows[0].Side != "front" || rows[1].Side != "rear" || rows[0].Polarity != "unknown" {
		t.Fatalf("bad faces: %d", len(rows))
	}
	mapping := "ports/" + rows[0].PortID.String() + "/mapping"
	input := map[string]any{"expected_version": 1, "polarity": "reverse", "evidence": "核对标签 01"}
	post(mapping, input)
	expectCode(t, send(mapping, uuid.NewString(), input), 409, response.CodeResourceConflict)
	if faces()[1].Polarity != "reverse" {
		t.Fatal("rear not mapped")
	}
	var n int64
	if err := f.container.DB.Table("cab_internal_link").Where("from_id=? AND from_lane=1 AND to_lane=2", rows[0].ID).Count(&n).Error; err != nil || n != 1 {
		t.Fatal("unexpected mapping")
	}
	cable := domain.CabCableInput{Code: "T-1", Kind: "trunk", Media: "OS2", LengthM: 30.5, CoreCount: 11, ConnectorA: "LC-DUPLEX", ConnectorB: "MPO-12", Polarity: "unknown"}
	expectCode(t, send("cables", uuid.NewString(), cable), 400, response.CodeParamInvalid)
	cable.CoreCount = 12
	cid := post("cables", cable)
	cores := receivingOK[domain.AssetRows[domain.CabCore]](t, f.app, "GET", root+"cores?cable_id="+cid.String(), f.token, nil)
	if len(cores.Items) != 12 || cores.Items[0].BChannel != nil || *cores.Items[11].PairNo != 6 {
		t.Fatal("core pairing or unknown mapping")
	}
	mapCable := "cables/" + cid.String() + "/mapping"
	trace := func(id uuid.UUID, query string) domain.CabTrace {
		return receivingOK[domain.CabTrace](t, f.app, "GET", root+"trace/"+id.String()+"?kind="+query, f.token, nil)
	}
	mpo := ends(cid)[6].ID
	if trace(mpo, "end").Left != "unknown" {
		t.Fatal("unknown cable traversed")
	}
	post(mapCable, input)
	old := trace(mpo, "end")
	if old.Hops[0].Lane != 2 || old.Hops[1].Core != 12 {
		t.Fatalf("breakout %+v", old)
	}
	expectCode(t, send(mapCable, uuid.NewString(), input), 409, response.CodeResourceConflict)
	reversed := receivingOK[domain.AssetRows[domain.CabCore]](t, f.app, "GET", root+"cores?cable_id="+cid.String(), f.token, nil)
	if reversed.Items[0].BChannel == nil || *reversed.Items[0].BChannel != 12 {
		t.Fatal("missing reverse mapping")
	}
	post(mapCable, map[string]any{"expected_version": 2, "polarity": "straight", "evidence": "复验"})
	if trace(mpo, "end").Version == old.Version || trace(mpo, "end&as_of="+old.AsOf.UTC().Format(time.RFC3339Nano)).Version != old.Version {
		t.Fatal("lost historical cable mapping")
	}
	e := ends(cid)
	if len(e) != 7 || e[6].Lanes != 12 {
		t.Fatal("breakout")
	}
	connect := func(end domain.CabEnd, face uuid.UUID, key string) apiResult {
		return send("ends/"+end.ID.String()+"/connect", key, map[string]any{"termination_id": face, "expected_version": end.Version, "evidence": "现场插接"})
	}
	expectCode(t, connect(e[6], rows[0].ID, uuid.NewString()), 400, response.CodeParamInvalid)
	var wg sync.WaitGroup
	var res [2]apiResult
	for i := range 2 {
		wg.Go(func() { res[i] = connect(e[i], rows[0].ID, uuid.NewString()) })
	}
	wg.Wait()
	if res[0].Status+res[1].Status != 609 {
		t.Fatalf("concurrent %d %d", res[0].Status, res[1].Status)
	}
	cable = domain.CabCableInput{Code: "J-1", Kind: "patch", Media: "OM4", LengthM: 2, CoreCount: 2, ConnectorA: "LC-DUPLEX", ConnectorB: "LC-DUPLEX", Polarity: "straight"}
	patch := post("cables", cable)
	plugs := ends(patch)
	key := uuid.NewString()
	for range 2 {
		expectCode(t, connect(plugs[0], rows[1].ID, key), 200, response.CodeSuccess)
	}
	expectCode(t, connect(plugs[1], rows[2].ID, uuid.NewString()), 200, response.CodeSuccess)
	plugs = ends(patch)
	unplug := "ends/" + plugs[0].ID.String() + "/disconnect"
	detach := map[string]any{"connection_id": plugs[0].ConnectionID, "expected_version": plugs[0].Version, "evidence": "仅拔 A 端"}
	post(unplug, detach)
	expectCode(t, send(unplug, uuid.NewString(), detach), 409, response.CodeResourceConflict)
	if latest := ends(patch); latest[0].ConnectionID != nil || latest[1].ConnectionID == nil {
		t.Fatal("incorrect remote state")
	}
	logs := receivingOK[domain.AssetRows[domain.CabConnection]](t, f.app, "GET", root+"connections?search=J-1", f.token, nil)
	if logs.Total != 2 || logs.Items[1].RemovalNote != "仅拔 A 端" {
		t.Fatal("missing history")
	}
	frames := receivingOK[domain.AssetRows[domain.CabFrame]](t, f.app, "GET", root+"frames", f.token, nil)
	if frames.Items[0].Mapped != 1 || frames.Items[0].Occupied != 2 {
		t.Fatalf("frame %+v", frames)
	}
	input["expected_version"] = 2
	input["polarity"] = "unknown"
	post(mapping, input)
	if faces()[0].Polarity != "unknown" {
		t.Fatal("mapping not withdrawn")
	}
	cables := receivingOK[domain.AssetRows[domain.CabCable]](t, f.app, "GET", root+"cables?search=J-1", f.token, nil)
	if cables.Total != 1 || cables.Items[0].Occupied != 1 {
		t.Fatal("count")
	}
	devices := receivingOK[domain.AssetRows[domain.CabFace]](t, f.app, "GET", root+"faces?side=device&available=true&connector=RJ45", f.token, nil)
	if devices.Total != 2 {
		t.Fatal("device face")
	}
	copper := post("cables", domain.CabCableInput{Code: "M-1", Kind: "patch", Media: "CAT6A", LengthM: 1, CoreCount: 1, ConnectorA: "RJ45", ConnectorB: "RJ45", Polarity: "straight"})
	expectCode(t, connect(ends(copper)[0], devices.Items[0].ID, uuid.NewString()), 200, response.CodeSuccess)

	// Two integrated duplex test sockets stand in for the HBA and switch.
	if err := f.container.DB.Exec(`WITH sockets AS (
 INSERT INTO cab_device_port(id,device_id,device_revision_id,port_name,protocol,connector_type,speed_bps,valid_from,created_by)
 SELECT gen_random_uuid(),device_id,device_revision_id,CASE WHEN device_id=? THEN 'HBA' ELSE 'Switch' END,'FC','LC-DUPLEX',32000000000,clock_timestamp(),created_by
 FROM cab_device_port WHERE port_name='MGMT' RETURNING id)
 INSERT INTO cab_termination(id,device_port_id,side,channel,number)
 SELECT gen_random_uuid(),id,'device',1,'1' FROM sockets`, f.devices[0].ID).Error; err != nil {
		t.Fatal(err)
	}
	ports := receivingOK[domain.AssetRows[domain.CabFace]](t, f.app, "GET", root+"faces?side=device&connector=LC-DUPLEX", f.token, nil).Items
	if len(ports) != 2 {
		t.Fatalf("got %d sockets", len(ports))
	}
	for _, i := range []int{4, 6, 8} {
		post("ports/"+rows[i].PortID.String()+"/mapping", map[string]any{"expected_version": 1, "polarity": "straight", "evidence": "直通"})
	}
	wire := func(code, kind string, a, b uuid.UUID) []domain.CabEnd {
		cable.Code, cable.Kind = code, kind
		id := post("cables", cable)
		pair := ends(id)
		for j, socket := range []uuid.UUID{a, b} {
			expectCode(t, connect(pair[j], socket, uuid.NewString()), 200, response.CodeSuccess)
		}
		return ends(id)
	}
	wire("HBA", "patch", ports[0].ID, rows[4].ID)
	middle := wire("Trunk", "trunk", rows[5].ID, rows[7].ID)
	last := wire("Switch", "patch", rows[6].ID, ports[1].ID)
	path := trace(*ports[0].DevicePortID, "device")
	if path.Left != "device" || path.Right != "device" || len(path.Hops) != 12 || path.Version != trace(*ports[1].DevicePortID, "device").Version || path.Version != trace(middle[1].ID, "end").Version {
		t.Fatalf("route %+v", path)
	}
	testCableBatch(t, f, room, ports[0], rows[10], last[1])
	testCableOrders(t, f, last[1], rows[10], rows[11])
	post("ends/"+last[1].ID.String()+"/disconnect", map[string]any{"expected_version": last[1].Version, "connection_id": last[1].ConnectionID, "evidence": "拆线"})
	if trace(ports[0].ID, "face").Right != "open" || trace(ports[0].ID, "face&as_of="+path.AsOf.UTC().Format(time.RFC3339Nano)).Version != path.Version {
		t.Fatal("history changed after disconnect")
	}
	wire("Loop", "patch", rows[8].ID, rows[9].ID)
	loop := trace(rows[8].ID, "face")
	if loop.Left != "loop" || loop.Version != trace(rows[9].ID, "face").Version {
		t.Fatal("loop not detected")
	}
	post("ports/"+rows[8].PortID.String()+"/mapping", map[string]any{"expected_version": 2, "polarity": "unknown", "evidence": "撤回"})
	if trace(rows[8].ID, "face").Left != "unknown" || trace(rows[9].ID, "face&as_of="+loop.AsOf.UTC().Format(time.RFC3339Nano)).Version != loop.Version {
		t.Fatal("changed previous panel mapping")
	}
	query := root + "trace/" + rows[0].ID.String() + "?kind=face"
	expectCode(t, receivingRequest(t, f.app, "GET", query, f.approver, "", nil), 403, response.CodePermissionDenied)
	for _, extra := range []string{"&lane=3", "&lane=0", "&as_of=bad", "&as_of=2999-01-01T00:00:00Z"} {
		expectCode(t, receivingRequest(t, f.app, "GET", query+extra, f.token, "", nil), 400, response.CodeParamInvalid)
	}
}
