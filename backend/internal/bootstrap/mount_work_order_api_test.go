package bootstrap

import (
	"fmt"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"infranexus/internal/core/response"
	"infranexus/internal/domain"
	"infranexus/internal/repository"
	"infranexus/internal/service"
)

type mountFixture struct {
	receivingFixture
	approver string
	acceptor string
	racks    []uuid.UUID
	subnet   domain.Subnet
	zone     domain.SecurityZone
	scope    domain.NetworkScope
	devices  []domain.AssetDevice
}

func newMountFixture(t *testing.T, devices, rackCount int) mountFixture {
	t.Helper()
	return mountFixtureForKind(t, devices, rackCount, "memory")
}
func mountFixtureForKind(t *testing.T, devices, rackCount int, kind string, serials ...string) mountFixture {
	t.Helper()
	var devicePorts []domain.PortTemplate
	if kind == "optical_module" {
		devicePorts = []domain.PortTemplate{{Name: "SFP0", Protocol: "FC", Connector: "SFP", SpeedMbps: 32000, Channels: []domain.PortChannel{{Number: "0"}}}}
	}
	f := receivingFixtureWithPorts(t, kind, devicePorts, devices)
	receivingJob := "/receiving-jobs/" + f.order.ID.String()
	items := make([]domain.QuickItem, 0, devices)
	for i := range devices {
		serial := fmt.Sprintf("MOUNT-%03d", i+1)
		if i < len(serials) {
			serial = serials[i]
		}
		item := f.scanQuick(t, receivingJob, serial)
		items = append(items, f.photoQuick(t, receivingJob, item))
	}
	batch := receivingOK[quickBatchResponse](t, f.app, "POST", receivingJob+"/submit-batch", f.token, selectQuick(items...))
	if batch.Receipt == nil || batch.Receipt.AcceptedDeviceCount != devices {
		t.Fatalf("failed to seed devices through receiving: %+v", batch)
	}

	var center domain.Warehouse
	if err := f.container.DB.First(&center, "id = ?", f.warehouse.ID).Error; err != nil {
		t.Fatal(err)
	}
	building := createTestLocation(t, f.app, f.token, "building", "上线楼栋", &center.DatacenterID, map[string]any{})
	room := createTestLocation(t, f.app, f.token, "room", "上线机房", &building.UID, map[string]any{"floor": 1})
	zone := managedCreate[domain.SecurityZone](t, f.app, f.token, "/api/v1/ipam/security-zones",
		map[string]any{"name": "测试生产区", "datacenter_id": center.DatacenterID})
	scope := managedCreate[domain.NetworkScope](t, f.app, f.token, "/api/v1/ipam/network-scopes",
		map[string]any{"name": "工单地址空间"})
	subnet := managedCreate[domain.Subnet](t, f.app, f.token, "/api/v1/ipam/subnets", map[string]any{
		"name": "工单管理网", "network_scope_id": scope.ID, "security_zone_id": zone.ID,
		"cidr": "10.41.0.0/24", "gateway": "10.41.0.1", "usage_type": "bmc", "is_allocatable": true,
	})
	out := mountFixture{receivingFixture: f, subnet: subnet, zone: zone, scope: scope}
	for i := range rackCount {
		rack := createTestLocation(t, f.app, f.token, "rack", fmt.Sprintf("B6-A%02d", i+1), &room.UID,
			map[string]any{"row": "A", "column": i + 1, "height_u": 42})
		expectCode(t, call(t, f.app, "PUT", "/api/v1/locations/nodes/"+rack.UID.String()+"/security-zone", f.token,
			map[string]any{"version": rack.Version, "security_zone_id": zone.ID}), 200, response.CodeSuccess)
		out.racks = append(out.racks, rack.UID)
	}
	role := managedCreate[domain.Role](t, f.app, f.token, "/api/v1/roles",
		map[string]any{"name": "上架审批岗", "code": "mount-approver"})
	grants := make([]string, 0)
	for _, route := range domain.MountRoutes() {
		if route.Permission == "approve" || route.Permission == "read" {
			grants = append(grants, domain.APIPermissionCode(route.Method, "/api/v1"+route.Path))
		}
	}
	expectCode(t, assignRolePermissions(t, f.app, f.token, role.ID, permissionIDs(t, f.container, grants...)), 200, response.CodeSuccess)
	user := createLocalUser(t, f.app, f.token, "mount-approver", map[string]any{"role_ids": []uuid.UUID{role.ID}})
	out.approver = tokenFor(t, f.app, user.Username, "Str0ng!pass")

	acceptRole := managedCreate[domain.Role](t, f.app, f.token, "/api/v1/roles",
		map[string]any{"name": "工单验收岗", "code": "mount-acceptor"})
	acceptGrants := make([]string, 0)
	for _, route := range domain.MountRoutes() {
		if route.Permission == "accept" || route.Permission == "read" {
			acceptGrants = append(acceptGrants, domain.APIPermissionCode(route.Method, "/api/v1"+route.Path))
		}
	}
	acceptGrants = append(acceptGrants, "work-orders:change")
	expectCode(t, assignRolePermissions(t, f.app, f.token, acceptRole.ID, permissionIDs(t, f.container, acceptGrants...)), 200, response.CodeSuccess)
	acceptUser := createLocalUser(t, f.app, f.token, "mount-acceptor", map[string]any{"role_ids": []uuid.UUID{acceptRole.ID}})
	out.acceptor = tokenFor(t, f.app, acceptUser.Username, "Str0ng!pass")
	page := receivingOK[response.PageData[domain.AssetDevice]](t, f.app, "GET", "/assets/devices?page_size=100", f.token, nil)
	out.devices = page.Items
	slices.SortFunc(out.devices, func(a, b domain.AssetDevice) int {
		return strings.Compare(a.SerialNumber, b.SerialNumber)
	})
	if len(out.devices) != devices {
		t.Fatalf("expected %d devices, got %d", devices, len(out.devices))
	}
	return out
}

func (f mountFixture) target(i, rack, unit int, address string) domain.MountTarget {
	target := domain.MountTarget{DeviceID: f.devices[i].ID, RackID: f.racks[rack], StartUnit: unit}
	if address != "" {
		target.Addresses = []domain.MountAddressPlan{{SubnetID: f.subnet.ID, Address: address, Role: "primary_management", Port: "BMC"}}
	}
	return target
}

func mountPath(order domain.MountOrder) string { return "/work-orders/" + order.ID.String() }

func mountTaskInput(title string, items []domain.MountTarget) domain.WorkOrderTaskInput {
	return domain.WorkOrderTaskInput{
		TaskType:   domain.TaskDeviceMount,
		StageOrder: 1,
		Sequence:   1,
		Title:      title,
		Payload:    domain.MountTaskPayload{Items: items},
	}
}

func (f mountFixture) createOrder(t *testing.T, title string, items []domain.MountTarget) domain.MountOrder {
	t.Helper()
	return receivingOK[domain.MountOrder](t, f.app, "POST", "/work-orders", f.token, domain.WorkOrderCommand{
		Title: title,
		Tasks: []domain.WorkOrderTaskInput{mountTaskInput(title, items)},
	})
}

func (f mountFixture) transition(t *testing.T, order domain.MountOrder, action, token string, cmd domain.WorkOrderCommand) domain.MountOrder {
	t.Helper()
	cmd.ExpectedVersion = order.Version
	return receivingOK[domain.MountOrder](t, f.app, "POST", mountPath(order)+"/"+action, token, cmd)
}

func (f mountFixture) detail(t *testing.T, order domain.MountOrder) domain.MountOrderDetail {
	t.Helper()
	return receivingOK[domain.MountOrderDetail](t, f.app, "GET", mountPath(order), f.token, nil)
}

func (f mountFixture) count(t *testing.T, table, field string, id uuid.UUID) int64 {
	t.Helper()
	var count int64
	if err := f.container.DB.Table(table).Where(field+" = ?", id).Count(&count).Error; err != nil {
		t.Fatal(err)
	}
	return count
}

func TestBulkMountWorkOrderFortyEightDevices(t *testing.T) {
	f := newMountFixture(t, 49, 3)
	taskTypes := receivingOK[[]domain.TaskTypeDescriptor](t, f.app, "GET", "/work-orders/task-types", f.token, nil)
	if len(taskTypes) != 8 {
		t.Fatalf("expected 8 registered task types, got %d", len(taskTypes))
	}
	workflows := receivingOK[[]domain.WorkflowTemplate](t, f.app, "GET", "/work-orders/workflows", f.token, nil)
	if len(workflows) == 0 || workflows[0].Code != domain.DefaultWorkflowTemplateCode {
		t.Fatalf("unexpected workflow templates: %+v", workflows)
	}
	available := receivingOK[response.PageData[domain.MountDeviceOption]](t, f.app, "GET", "/work-orders/options/devices?task_type=device.mount&page_size=20", f.token, nil)
	racks := receivingOK[response.PageData[domain.MountRackOption]](t, f.app, "GET", "/work-orders/options/racks", f.token, nil)
	if available.Total != 49 || len(available.Items) != 20 || racks.Total != 3 {
		t.Fatalf("wrong initial planner options: devices=%d racks=%d", available.Total, racks.Total)
	}
	for _, query := range []string{"page_size=100", "page_size=100&search=10.41.0.0%2F24"} {
		subnets := receivingOK[response.PageData[domain.Subnet]](t, f.app, "GET", "/work-orders/options/subnets?"+query, f.token, nil)
		if subnets.Total != 1 || len(subnets.Items) != 1 {
			t.Fatalf("unexpected subnet options for %q: total=%d items=%d", query, subnets.Total, len(subnets.Items))
		}
		subnet := subnets.Items[0]
		if subnet.ID != f.subnet.ID || subnet.Name != f.subnet.Name || subnet.CIDR != f.subnet.CIDR ||
			subnet.NetworkScopeID != f.subnet.NetworkScopeID || subnet.SecurityZoneID != f.subnet.SecurityZoneID {
			t.Fatalf("subnet option lost IPAM fields: %+v", subnet)
		}
	}
	targets := make([]domain.MountTarget, 0, 48)
	for i := range 48 {
		address := ""
		if i < 40 {
			address = "10.41.0." + strconv.Itoa(10+i)
		}
		targets = append(targets, f.target(i, i/16, (i%16)*2+1, address))
	}
	other := f.createOrder(t, "抢占同一 U 位和 IP", []domain.MountTarget{f.target(48, 0, 1, "10.41.0.10")})
	other = f.transition(t, other, "submit", f.token, domain.WorkOrderCommand{})
	order := f.createOrder(t, "三个机柜批量上架48台", targets)
	if len(order.Tasks) != 1 {
		t.Fatalf("invalid draft task count: %s tasks=%d", order.ID, len(order.Tasks))
	}
	taskID := order.Tasks[0].ID
	edit := domain.WorkOrderCommand{
		ExpectedVersion: order.Version,
		Title:           order.Title,
		Notes:           "分两批执行",
		Tasks:           []domain.WorkOrderTaskInput{{ID: &taskID, TaskType: domain.TaskDeviceMount, StageOrder: 1, Sequence: 1, Title: order.Title, Payload: domain.MountTaskPayload{Items: targets}}},
	}
	order = receivingOK[domain.MountOrder](t, f.app, "PUT", mountPath(order), f.token, edit)
	expectCode(t, receivingRequest(t, f.app, "PUT", mountPath(order), f.token, uuid.NewString(), edit), 409, response.CodeResourceConflict)
	preview := receivingOK[domain.WorkOrderPreview](t, f.app, "GET", mountPath(order)+"/preview", f.token, nil)
	if !preview.Ready || len(preview.Issues) != 0 {
		t.Fatalf("valid plan reported conflicts: %+v", preview.Issues)
	}
	order = f.transition(t, order, "submit", f.token, domain.WorkOrderCommand{})
	expectCode(t, receivingRequest(t, f.app, "POST", mountPath(order)+"/approve", f.token, uuid.NewString(),
		domain.WorkOrderCommand{ExpectedVersion: order.Version}), 403, response.CodePermissionDenied)
	order = f.transition(t, order, "approve", f.approver, domain.WorkOrderCommand{})
	expectCode(t, receivingRequest(t, f.app, "POST", mountPath(other)+"/approve", f.approver, uuid.NewString(),
		domain.WorkOrderCommand{ExpectedVersion: other.Version}), 409, response.CodeResourceConflict)
	if remaining := f.detail(t, other); remaining.State != domain.MountSubmitted || remaining.Version != other.Version {
		t.Fatal("a failed approval changed the competing draft")
	}
	if f.count(t, "dc_rack_unit_allocation", "order_id", order.ID) != 96 ||
		f.count(t, "ipam_allocation", "order_id", order.ID) != 40 ||
		f.count(t, "ast_ticket_device_claim", "order_id", order.ID) != 48 ||
		f.count(t, "dc_rack_unit_allocation", "order_id", other.ID) != 0 ||
		f.count(t, "ipam_allocation", "order_id", other.ID) != 0 {
		t.Fatal("approval did not reserve exactly the main order resources")
	}
	addrPath := "/ipam/subnets/" + f.subnet.ID.String() + "/addresses/10.41.0.10"
	addr := receivingOK[domain.IPAddressView](t, f.app, "GET", addrPath, f.token, nil)
	if addr.AllocationState != "reserved" || addr.Available || addr.Assignment == nil || addr.Assignment.DeviceID != targets[0].DeviceID {
		t.Fatalf("IPAM did not reflect preallocation: %+v", addr)
	}
	rackPath := "/api/v1/locations/nodes/" + f.racks[0].String()
	rack := decode[domain.LocationNode](t, call(t, f.app, "GET", rackPath, f.token, nil).Data)
	expectCode(t, call(t, f.app, "PUT", rackPath+"/security-zone", f.token,
		map[string]any{"version": rack.Version, "security_zone_id": nil}), 409, response.CodeResourceConflict)
	if order.State != domain.MountExecuting {
		t.Fatalf("expected approve to enter executing immediately, got state=%s", order.State)
	}
	now := time.Now().UTC()
	facts := make([]domain.WorkOrderFactInput, len(targets))
	for i, target := range targets {
		did := target.DeviceID
		facts[i] = domain.WorkOrderFactInput{
			TaskID: taskID, DeviceID: &did, SubjectKey: did.String(), Outcome: "installed", EffectiveAt: now,
			Evidence: "已核对机柜位置、供电及标签，线缆现场复核", NetworkVerified: len(target.Addresses) > 0,
		}
	}
	order = f.transition(t, order, "execution", f.token, domain.WorkOrderCommand{Facts: facts[:24]})
	expectCode(t, receivingRequest(t, f.app, "POST", mountPath(order)+"/submit-acceptance", f.token, uuid.NewString(),
		domain.WorkOrderCommand{ExpectedVersion: order.Version}), 409, response.CodeResourceConflict)
	expectCode(t, receivingRequest(t, f.app, "POST", mountPath(order)+"/cancel", f.token, uuid.NewString(),
		domain.WorkOrderCommand{ExpectedVersion: order.Version, Reason: "未复原，拒绝取消"}), 409, response.CodeResourceConflict)
	order = f.transition(t, order, "execution", f.token, domain.WorkOrderCommand{Facts: facts[24:]})
	order = f.transition(t, order, "submit-acceptance", f.token, domain.WorkOrderCommand{})
	order = f.transition(t, order, "return", f.token, domain.WorkOrderCommand{Reason: "重新核对机柜面板标签"})
	if detail := f.detail(t, order); detail.State != domain.MountExecuting || len(detail.LatestFacts) != 48 {
		t.Fatal("acceptance return lost field facts")
	}
	order = f.transition(t, order, "submit-acceptance", f.token, domain.WorkOrderCommand{})
	conflict := receivingOK[domain.IPConflict](t, f.app, "POST", addrPath+"/conflicts", f.token,
		domain.IPConflictRequest{ObservedIdentity: "测试网卡", EvidenceRef: "现场核验记录", ObservedAt: time.Now().UTC()})
	expectCode(t, receivingRequest(t, f.app, "POST", mountPath(order)+"/accept", f.acceptor, uuid.NewString(),
		domain.WorkOrderCommand{ExpectedVersion: order.Version}), 409, response.CodeResourceConflict)
	receivingOK[struct{}](t, f.app, "PATCH", addrPath+"/conflicts/"+conflict.ID.String()+"/resolve", f.token,
		domain.IPConflictResolution{Reason: "确认冲突已解除"})
	if err := f.container.DB.Exec("ALTER TABLE ast_lifecycle_outbox ADD CONSTRAINT reject_test_completion CHECK (event_type <> 'asset.mount.completed')").Error; err != nil {
		t.Fatal(err)
	}
	bad := receivingRequest(t, f.app, "POST", mountPath(order)+"/accept", f.acceptor, uuid.NewString(), domain.WorkOrderCommand{ExpectedVersion: order.Version})
	if bad.Status != 500 {
		t.Fatalf("injected outbox failure returned %d", bad.Status)
	}
	if detail := f.detail(t, order); detail.State != domain.MountAcceptancePending || detail.CompletedAt != nil ||
		len(detail.LatestFacts) != 48 {
		t.Fatal("failed acceptance committed state or lost field facts")
	}
	if addr := receivingOK[domain.IPAddressView](t, f.app, "GET", addrPath, f.token, nil); addr.AllocationState != "reserved" {
		t.Fatal("failed acceptance committed the IP transition")
	}
	if err := f.container.DB.Exec("ALTER TABLE ast_lifecycle_outbox DROP CONSTRAINT reject_test_completion").Error; err != nil {
		t.Fatal(err)
	}
	key := uuid.NewString()
	acceptance := domain.WorkOrderCommand{ExpectedVersion: order.Version}
	var completed domain.MountOrder
	for range 2 {
		result := receivingRequest(t, f.app, "POST", mountPath(order)+"/accept", f.acceptor, key, acceptance)
		expectCode(t, result, 200, response.CodeSuccess)
		completed = decode[domain.MountOrder](t, result.Data)
		if completed.State != domain.MountCompleted || completed.CompletedAt == nil || completed.Version != order.Version+1 {
			t.Fatalf("incorrect archived result: %s v%d", completed.State, completed.Version)
		}
	}
	acceptance.Reason = "同键改变请求"
	expectCode(t, receivingRequest(t, f.app, "POST", mountPath(order)+"/accept", f.acceptor, key, acceptance), 409, response.CodeResourceConflict)
	if f.count(t, "ast_execution_fact", "order_id", order.ID) != 48 ||
		f.count(t, "ast_lifecycle_outbox", "order_id", order.ID) != 96 ||
		f.count(t, "ast_ticket_device_claim", "order_id", order.ID) != 0 {
		t.Fatal("wrong fact, outbox, or active claim counts after acceptance replay")
	}
	ledger := receivingOK[response.PageData[struct {
		domain.AssetDevice
		domain.DeviceLedgerInfo
	}]](t, f.app, "GET", "/assets/devices?lifecycle_state=in_service&page_size=100", f.token, nil)
	if ledger.Total != 48 {
		t.Fatalf("in-service ledger count=%d", ledger.Total)
	}
	for _, device := range ledger.Items {
		if device.CurrentCustodyLocationID != nil || device.CurrentRackID == nil || device.MountedHeightU == nil || *device.MountedHeightU != 2 {
			t.Fatalf("ledger still shows wrong location for %s", device.SerialNumber)
		}
	}
	addressHistory := receivingOK[response.PageData[domain.IPAddressAllocationHistory]](t, f.app, "GET", addrPath+"/allocation-history", f.token, nil)
	if addressHistory.Total != 2 || addressHistory.Items[0].AssetCode != f.devices[0].AssetCode ||
		addressHistory.Items[0].OrderID != order.ID || addressHistory.Items[0].ToState != "in_use" {
		t.Fatal("IPAM could not trace the IP back to the device and its work order")
	}
	assetHistory := "/work-orders/devices/" + targets[0].DeviceID.String()
	position := receivingOK[response.PageData[domain.MountPositionEvent]](t, f.app, "GET", assetHistory+"/position-history", f.token, nil)
	ips := receivingOK[response.PageData[domain.MountDeviceIPEvent]](t, f.app, "GET", assetHistory+"/ip-history", f.token, nil)
	if position.Total != 2 || position.Items[0].State != "in_use" || position.Items[0].FieldAt == nil ||
		ips.Total != 2 || ips.Items[0].ToState != "in_use" || ips.Items[0].FieldAt == nil {
		t.Fatal("asset position or IP history lost the formal or field time")
	}
}

func TestMountConcurrentApprovalReleaseAndExpiry(t *testing.T) {
	f := newMountFixture(t, 2, 1)
	a := f.createOrder(t, "计划 A", []domain.MountTarget{f.target(0, 0, 1, "10.41.0.10")})
	b := f.createOrder(t, "计划 B", []domain.MountTarget{f.target(1, 0, 1, "10.41.0.10")})
	orders := [2]domain.MountOrder{
		f.transition(t, a, "submit", f.token, domain.WorkOrderCommand{}),
		f.transition(t, b, "submit", f.token, domain.WorkOrderCommand{}),
	}

	var outcome [2]apiResult
	var wg sync.WaitGroup
	start := make(chan struct{})
	for i, order := range orders {
		wg.Go(func() {
			<-start
			outcome[i] = receivingRequest(t, f.app, "POST", mountPath(order)+"/approve", f.approver, uuid.NewString(),
				domain.WorkOrderCommand{ExpectedVersion: order.Version})
		})
	}
	close(start)
	wg.Wait()
	winner, loser := 0, 1
	if outcome[1].Status == 200 {
		winner, loser = 1, 0
	}
	expectCode(t, outcome[winner], 200, response.CodeSuccess)
	expectCode(t, outcome[loser], 409, response.CodeResourceConflict)
	svc := service.NewMountService(repository.NewMountRepository(f.container.DB), repository.NewManagedUnitOfWork(f.container.DB),
		repository.NewLocationInventoryRepository(f.container.DB), repository.NewAddressPoolRepository(f.container.DB))
	expireAt := time.Now().Add(-time.Minute)
	if err := f.container.DB.Model(&domain.MountOrder{}).Where("id = ?", orders[winner].ID).
		Update("reservation_expires_at", expireAt).Error; err != nil {
		t.Fatal(err)
	}
	if err := svc.Expire(t.Context()); err != nil {
		t.Fatal(err)
	}
	if expired := f.detail(t, orders[winner]); expired.State != domain.MountDraft || expired.ReservationExpiresAt != nil {
		t.Fatal("unstarted expired reservations did not return to draft")
	}
	order := f.transition(t, orders[loser], "approve", f.approver, domain.WorkOrderCommand{})
	if order.State != domain.MountExecuting {
		t.Fatalf("expected approve to enter executing immediately, got %s", order.State)
	}
	did := f.devices[loser].ID
	order = f.transition(t, order, "execution", f.token, domain.WorkOrderCommand{Facts: []domain.WorkOrderFactInput{{
		TaskID: order.Tasks[0].ID, DeviceID: &did, SubjectKey: did.String(), Outcome: "installed",
		NetworkVerified: true, EffectiveAt: time.Now().UTC(), Evidence: "现场已完成物理安装",
	}}})
	if err := f.container.DB.Model(&domain.MountOrder{}).Where("id = ?", order.ID).
		Update("reservation_expires_at", expireAt).Error; err != nil {
		t.Fatal(err)
	}
	if err := svc.Expire(t.Context()); err != nil {
		t.Fatal(err)
	}
	if detail := f.detail(t, order); detail.State != domain.MountExecuting || f.count(t, "dc_rack_unit_allocation", "order_id", order.ID) != 2 {
		t.Fatal("expiry released resources after field execution facts were recorded")
	}
	order = f.transition(t, order, "execution", f.token, domain.WorkOrderCommand{Facts: []domain.WorkOrderFactInput{{
		TaskID: order.Tasks[0].ID, DeviceID: &did, SubjectKey: did.String(), Outcome: "restored",
		NetworkVerified: true, EffectiveAt: time.Now().UTC(), Evidence: "现场复原并确认地址撤回",
	}}})
	order = f.transition(t, order, "cancel", f.token, domain.WorkOrderCommand{Reason: "现场复原后撤销"})
	if order.State != domain.MountCanceled || f.count(t, "ast_ticket_device_claim", "order_id", order.ID) != 0 ||
		f.count(t, "dc_rack_unit_allocation", "order_id", order.ID) != 0 {
		t.Fatal("restored order did not release reservations")
	}
	ip := receivingOK[domain.IPAddressView](t, f.app, "GET", "/ipam/subnets/"+f.subnet.ID.String()+"/addresses/10.41.0.10", f.token, nil)
	if ip.AllocationState != "free" || !ip.Available {
		t.Fatal("IPAM did not release the restored address")
	}
}
