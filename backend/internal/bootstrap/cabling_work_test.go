package bootstrap

import (
	"github.com/google/uuid"
	"infranexus/internal/core/response"
	"infranexus/internal/domain"
	"sync"
	"testing"
)

func testCableOrders(t *testing.T, f mountFixture, end domain.CabEnd, free, other domain.CabFace) {
	var role domain.Role
	if err := f.container.DB.Where("code=?", "mount-approver").First(&role).Error; err != nil {
		t.Fatal(err)
	}
	grants := []string{"work-orders:change"}
	for _, route := range domain.MountRoutes() {
		if route.Permission == "approve" || route.Permission == "read" {
			grants = append(grants, domain.APIPermissionCode(route.Method, "/api/v1"+route.Path))
		}
	}
	expectCode(t, assignRolePermissions(t, f.app, f.token, role.ID, permissionIDs(t, f.container, grants...)), 200, response.CodeSuccess)
	makeOrder := func(p domain.CabWork) domain.MountOrder {
		o := receivingOK[domain.MountOrder](t, f.app, "POST", "/work-orders", f.token, domain.WorkOrderCommand{Title: "线路测试", Tasks: []domain.WorkOrderTaskInput{{Title: "布线", TaskType: domain.TaskCabling, StageOrder: 1, Sequence: 1, Payload: p}}})
		return f.transition(t, o, "submit", f.token, domain.WorkOrderCommand{})
	}
	approve := func(o domain.MountOrder) domain.MountOrder {
		return f.transition(t, o, "approve", f.approver, domain.WorkOrderCommand{})
	}
	record := func(o domain.MountOrder, outcome string) domain.MountOrder {
		return f.transition(t, o, "execution", f.token, domain.WorkOrderCommand{Facts: []domain.WorkOrderFactInput{{TaskID: o.Tasks[0].ID, SubjectKey: "line", Outcome: outcome, Evidence: "现场核对"}}})
	}
	finish := func(o domain.MountOrder) {
		o = record(o, "completed")
		o = f.transition(t, o, "submit-acceptance", f.token, domain.WorkOrderCommand{})
		accepted := f.transition(t, o, "accept", f.acceptor, domain.WorkOrderCommand{})
		if len(f.detail(t, accepted).CablePaths[o.Tasks[0].ID]) == 0 {
			t.Fatal("missing archived paths")
		}
	}
	const root = "/assets/cabling/"
	version := func(lane string) string {
		return receivingOK[domain.CabTrace](t, f.app, "GET", root+"trace/"+end.ID.String()+"?kind=end&lane="+lane, f.token, nil).Version
	}
	pair := domain.CabWork{Operation: "activate", EndID: end.ID, ExpectedVersion: end.Version, Lane: 1, Pair: true, Versions: []string{version("1"), version("2")}}
	single := pair
	single.Pair = false
	single.Versions = single.Versions[:1]
	plans := []domain.CabWork{single, pair}
	orders := []domain.MountOrder{makeOrder(single), makeOrder(pair)}
	var wg sync.WaitGroup
	var result [2]apiResult
	for i := range orders {
		wg.Go(func() {
			o := orders[i]
			result[i] = receivingRequest(t, f.app, "POST", mountPath(o)+"/approve", f.approver, uuid.NewString(), domain.WorkOrderCommand{ExpectedVersion: o.Version})
		})
	}
	wg.Wait()
	if result[0].Status+result[1].Status != 609 {
		t.Fatalf("race %d %d", result[0].Status, result[1].Status)
	}
	winner := 0
	if result[1].Status == 200 {
		winner = 1
	}
	o := f.detail(t, orders[winner]).MountOrder
	finish(record(o, "failed"))
	routes := receivingOK[struct {
		Items []struct{} `json:"items"`
	}](t, f.app, "POST", root+"paths/preview", f.token, map[string]any{"face_id": end.TerminationID, "channels": 2})
	if len(routes.Items) != 0 {
		t.Fatal("occupied route still offered")
	}
	unplug := func() {
		expectCode(t, receivingRequest(t, f.app, "POST", root+"ends/"+end.ID.String()+"/disconnect", f.token, uuid.NewString(), map[string]any{"expected_version": end.Version, "connection_id": end.ConnectionID, "evidence": "抢占"}), 409, response.CodeResourceConflict)
	}
	unplug()
	release := plans[winner]
	release.Operation = "release"
	stale := makeOrder(release)
	finish(approve(makeOrder(release)))
	finish(approve(makeOrder(plans[winner])))
	expectCode(t, receivingRequest(t, f.app, "POST", mountPath(stale)+"/approve", f.approver, uuid.NewString(), domain.WorkOrderCommand{ExpectedVersion: stale.Version}), 409, response.CodeResourceConflict)
	finish(approve(makeOrder(release)))
	move := domain.CabWork{Operation: "move", EndID: end.ID, ExpectedVersion: end.Version, Target: &free.ID}
	reserved := approve(makeOrder(move))
	unplug()
	f.transition(t, reserved, "cancel", f.token, domain.WorkOrderCommand{Reason: "计划取消"})
	// Operate on a separate patch cord so the original trace remains unchanged.
	wire := receivingOK[domain.CabCable](t, f.app, "POST", root+"cables", f.token, domain.CabCableInput{Code: "WO", Kind: "patch", Media: "OS2", LengthM: 2, CoreCount: 2, ConnectorA: "LC-DUPLEX", ConnectorB: "LC-DUPLEX", Polarity: "straight"})
	ends := func() []domain.CabEnd {
		return receivingOK[domain.AssetRows[domain.CabEnd]](t, f.app, "GET", root+"ends?cable_id="+wire.ID.String(), f.token, nil).Items
	}
	plug := ends()[0]
	connect := domain.CabWork{Operation: "connect", EndID: plug.ID, ExpectedVersion: plug.Version, Target: &free.ID}
	second := connect
	second.EndID = ends()[1].ID
	second.Target = &other.ID
	partial := receivingOK[domain.MountOrder](t, f.app, "POST", "/work-orders", f.token, domain.WorkOrderCommand{Title: "两端分步布线", Tasks: []domain.WorkOrderTaskInput{{TaskType: domain.TaskCabling, Payload: connect}, {TaskType: domain.TaskCabling, Payload: second}}})
	partial = approve(f.transition(t, partial, "submit", f.token, domain.WorkOrderCommand{}))
	partial = record(partial, "completed")
	f.transition(t, partial, "cancel", f.token, domain.WorkOrderCommand{Reason: "远端暂缓"})
	pairEnds := ends()
	if pairEnds[0].ConnectionID == nil || pairEnds[1].ConnectionID != nil || pairEnds[1].Reserved != 0 {
		t.Fatal("partial cancellation changed physical state")
	}
	moving := approve(makeOrder(domain.CabWork{Operation: "move", EndID: plug.ID, ExpectedVersion: pairEnds[0].Version, Target: &other.ID}))
	db := f.container.DB
	if err := db.Exec("ALTER TABLE cab_connection ADD CONSTRAINT test_reject_new CHECK(disconnected_at IS NOT NULL) NOT VALID").Error; err != nil {
		t.Fatal(err)
	}
	key := uuid.NewString()
	retry := func() apiResult {
		return receivingRequest(t, f.app, "POST", mountPath(moving)+"/execution", f.token, key, domain.WorkOrderCommand{ExpectedVersion: moving.Version, Facts: []domain.WorkOrderFactInput{{TaskID: moving.Tasks[0].ID, SubjectKey: "line", Outcome: "completed", Evidence: "改线"}}})
	}
	if retry().Status == 200 {
		t.Fatal("unexpected success")
	}
	if current := ends()[0]; current.ConnectionID == nil || *current.ConnectionID != *pairEnds[0].ConnectionID || current.Version != pairEnds[0].Version {
		t.Fatal("move did not roll back")
	}
	if err := db.Exec("ALTER TABLE cab_connection DROP CONSTRAINT test_reject_new").Error; err != nil {
		t.Fatal(err)
	}
	for range 2 {
		expectCode(t, retry(), 200, response.CodeSuccess)
	}
	moving = f.transition(t, f.detail(t, moving).MountOrder, "submit-acceptance", f.token, domain.WorkOrderCommand{})
	f.transition(t, moving, "accept", f.acceptor, domain.WorkOrderCommand{})
	history := receivingOK[domain.AssetRows[domain.CabConnection]](t, f.app, "GET", root+"connections?cable_id="+wire.ID.String(), f.token, nil)
	if history.Total != 2 || history.Items[1].DisconnectOrderID == nil || *history.Items[1].DisconnectOrderID != moving.ID || history.Items[0].ConnectOrderID == nil || *history.Items[0].ConnectOrderID != moving.ID {
		t.Fatal("missing work order references")
	}
	connected := ends()[0]
	if connected.ConnectionID == nil || *connected.TerminationID != other.ID {
		t.Fatal("not connected")
	}
	finish(approve(makeOrder(domain.CabWork{Operation: "disconnect", EndID: plug.ID, ExpectedVersion: connected.Version})))
	if ends()[0].ConnectionID != nil {
		t.Fatal("not disconnected")
	}
}
