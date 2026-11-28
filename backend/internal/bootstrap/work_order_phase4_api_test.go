package bootstrap

import (
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"infranexus/internal/core/response"
	"infranexus/internal/domain"
)

func TestWorkOrderVisibilityIsolation(t *testing.T) {
	f := newMountFixture(t, 1, 1)

	creatorUser, _, creatorTok := createWorkOrderActor(t, f, "role-wo-creator", "工单发起人", "wo-creator-1", "read", "plan", "submit", "change")
	approverUser, _, approverTok := createWorkOrderActor(t, f, "role-wo-approver", "工单确认人", "wo-approver-1", "read", "approve", "change")
	execUser, _, execTok := createWorkOrderActor(t, f, "role-wo-exec", "工单执行人", "wo-exec-1", "read", "execute", "change")
	_, _, acceptorTok := createWorkOrderActor(t, f, "role-wo-accept", "工单验收人", "wo-accept-1", "read", "accept", "change")
	_, _, bystanderTok := createWorkOrderActor(t, f, "role-wo-other", "无关人员", "wo-bystander-1", "read")
	_ = creatorUser
	_ = approverUser

	wf := receivingOK[domain.WorkflowTemplate](t, f.app, "POST", "/work-orders/workflow-templates", f.token, domain.WorkflowTemplateCommand{
		Code:         "vis-isolation-flow",
		Name:         "可见性隔离测试流",
		TaskTypes:    []string{domain.TaskDeviceMount},
		ApprovalMode: "single",
		ApprovalSteps: []domain.WorkflowStepDefinition{
			{StepOrder: 1, StepName: "执行确认", Mode: "single", ApproverRoles: []string{"role-wo-approver"}},
		},
		AcceptorRoles: []string{"role-wo-accept"},
		AutoExecute:   true,
	})

	order := receivingOK[domain.MountOrder](t, f.app, "POST", "/work-orders", creatorTok, domain.WorkOrderCommand{
		Title:              "可见性隔离工单",
		WorkflowTemplateID: &wf.ID,
		Tasks: []domain.WorkOrderTaskInput{{
			TaskType:   domain.TaskDeviceMount,
			StageOrder: 1,
			Sequence:   1,
			Title:      "Wave 1 上架",
			AssigneeID: &execUser.ID,
			Payload:    domain.MountTaskPayload{Items: []domain.MountTarget{f.target(0, 0, 1, "10.41.0.10")}},
		}},
	})

	listVisible := func(tok string) bool {
		page := receivingOK[response.PageData[domain.MountOrder]](t, f.app, "GET", "/work-orders?page_size=50", tok, nil)
		return slices.ContainsFunc(page.Items, func(o domain.MountOrder) bool { return o.ID == order.ID })
	}

	// Draft: creator + admin see it; bystander + approver + executor + acceptor do NOT.
	if !listVisible(creatorTok) || !listVisible(f.token) {
		t.Fatal("creator or admin should see draft order")
	}
	for _, tok := range []string{bystanderTok, approverTok, execTok, acceptorTok} {
		if listVisible(tok) {
			t.Fatal("non-creator user should not list another user's draft order")
		}
		expectCode(t, receivingRequest(t, f.app, "GET", mountPath(order), tok, "", nil), 403, response.CodePermissionDenied)
		expectCode(t, receivingRequest(t, f.app, "GET", mountPath(order)+"/preview", tok, "", nil), 403, response.CodePermissionDenied)
		expectCode(t, receivingRequest(t, f.app, "GET", mountPath(order)+"/history", tok, "", nil), 403, response.CodePermissionDenied)
		expectCode(t, receivingRequest(t, f.app, "GET", mountPath(order)+"/execution", tok, "", nil), 403, response.CodePermissionDenied)
	}

	// Submit: approver now sees it; bystander & executor still do NOT.
	order = f.transition(t, order, "submit", creatorTok, domain.WorkOrderCommand{})
	if !listVisible(approverTok) || !listVisible(creatorTok) {
		t.Fatal("creator and approver should see submitted order")
	}
	if listVisible(bystanderTok) {
		t.Fatal("bystander should not see submitted order")
	}
	expectCode(t, receivingRequest(t, f.app, "GET", mountPath(order), bystanderTok, "", nil), 403, response.CodePermissionDenied)

	// Approve -> executing: assigned executor now sees it; approver (participated) still sees it; bystander & acceptor do NOT.
	order = f.transition(t, order, "approve", approverTok, domain.WorkOrderCommand{})
	if order.State != domain.MountExecuting {
		t.Fatalf("expected direct transition to executing, got %s", order.State)
	}
	if !listVisible(execTok) || !listVisible(approverTok) || !listVisible(creatorTok) {
		t.Fatal("participants and assignee should see executing order")
	}
	if listVisible(bystanderTok) || listVisible(acceptorTok) {
		t.Fatal("non-participant non-active roles should not see executing order")
	}

	// Complete execution + submit acceptance: acceptor now sees it; bystander still does NOT.
	did := f.devices[0].ID
	order = f.transition(t, order, "execution", execTok, domain.WorkOrderCommand{
		Facts: []domain.WorkOrderFactInput{{
			TaskID: order.Tasks[0].ID, DeviceID: &did, SubjectKey: did.String(), Outcome: "installed",
			EffectiveAt: time.Now().UTC(), Evidence: "已上架安装", NetworkVerified: true,
		}},
	})
	order = f.transition(t, order, "submit-acceptance", execTok, domain.WorkOrderCommand{})
	if !listVisible(acceptorTok) {
		t.Fatal("eligible acceptor should see acceptance_pending order")
	}
	if listVisible(bystanderTok) {
		t.Fatal("bystander must remain isolated in acceptance_pending")
	}
	expectCode(t, receivingRequest(t, f.app, "GET", mountPath(order), bystanderTok, "", nil), 403, response.CodePermissionDenied)

	// Detail also returns readable actor names & rack/subnet context.
	det := f.detail(t, order)
	if det.CreatorName == "" || det.ApprovedByName == "" || len(det.RackContext) == 0 || len(det.SubnetContext) == 0 {
		t.Fatalf("expected detail actor names & context maps populated, got creator=%q approver=%q racks=%d subnets=%d",
			det.CreatorName, det.ApprovedByName, len(det.RackContext), len(det.SubnetContext))
	}
}

func TestWorkOrderAutoExecuteWarrantyAndEmptyUUIDValidation(t *testing.T) {
	f := newMountFixture(t, 1, 1)
	_, _, approverTok := createWorkOrderActor(t, f, "role-war-approver", "维保确认人", "war-approver", "read", "approve", "change")

	// 1. Empty string rack_id / warehouse_id should NOT return "任务载荷格式无效",
	//    instead sanitize to zero UUID and return clear field error.
	badMount := receivingRequest(t, f.app, "POST", "/work-orders", f.token, uuid.NewString(), map[string]any{
		"title": "空机柜提示验证",
		"tasks": []any{map[string]any{
			"task_type":   domain.TaskDeviceMount,
			"stage_order": 1,
			"sequence":    1,
			"title":       "上架",
			"payload": map[string]any{
				"items": []any{map[string]any{
					"device_id":  f.devices[0].ID.String(),
					"rack_id":    "",
					"start_unit": 0,
				}},
			},
		}},
	})
	if badMount.Status != 400 && badMount.Status != 409 {
		t.Fatalf("expected 400 or 409 for empty rack_id, got %d msg=%s", badMount.Status, badMount.Message)
	}
	if strings.Contains(badMount.Message, "任务载荷格式无效") {
		t.Fatalf("empty UUID string leaked raw JSON unmarshal error: %s", badMount.Message)
	}

	// 2. Auto-executed Wave 1 (device.warranty, default execution_mode=auto) automatically runs on Approve
	//    and immediately unlocks Wave 2 (generic.manual)!
	order := receivingOK[domain.MountOrder](t, f.app, "POST", "/work-orders", f.token, domain.WorkOrderCommand{
		Title: "维保自动执行解锁波次工单",
		Tasks: []domain.WorkOrderTaskInput{
			{
				TaskType:   domain.TaskDeviceWarranty,
				StageOrder: 1,
				Sequence:   1,
				Title:      "Wave 1 自动续保",
				Payload: domain.WarrantyTaskPayload{
					Warranty: &domain.WarrantyTerms{Months: 24, Provider: "原厂维保"},
					Items:    []domain.WarrantyTarget{{DeviceID: f.devices[0].ID}},
				},
			},
			{
				TaskType:   domain.TaskGenericManual,
				StageOrder: 2,
				Sequence:   1,
				Title:      "Wave 2 人工核验清单",
				Payload: domain.ManualTaskPayload{
					Items: []domain.ManualChecklistItem{{ItemKey: "label_ok", Label: "粘贴新维保标签", Required: true}},
				},
			},
		},
	})
	if order.Tasks[0].ExecutionMode != domain.ExecutionModeAuto || order.Tasks[1].ExecutionMode != domain.ExecutionModeManual {
		t.Fatalf("unexpected default execution modes: %+v %+v", order.Tasks[0].ExecutionMode, order.Tasks[1].ExecutionMode)
	}
	order = f.transition(t, order, "submit", f.token, domain.WorkOrderCommand{})
	order = f.transition(t, order, "approve", approverTok, domain.WorkOrderCommand{})
	if order.State != domain.MountExecuting {
		t.Fatalf("expected order in executing after approve, got %s", order.State)
	}
	if order.Tasks[0].State != domain.TaskCompleted || order.Tasks[0].AutoExecStatus != "succeeded" {
		t.Fatalf("expected Wave 1 warranty auto-task completed, got state=%s status=%s err=%s",
			order.Tasks[0].State, order.Tasks[0].AutoExecStatus, order.Tasks[0].AutoExecError)
	}
	if order.Tasks[1].State != domain.TaskReady {
		t.Fatalf("expected Wave 2 manual task immediately unlocked as ready, got %s", order.Tasks[1].State)
	}

	// Wave 2 can now be recorded directly and submitted for acceptance.
	order = f.transition(t, order, "execution", f.token, domain.WorkOrderCommand{
		Facts: []domain.WorkOrderFactInput{{
			TaskID:          order.Tasks[1].ID,
			SubjectKey:      "label_ok",
			Outcome:         "completed",
			EffectiveAt:     time.Now().UTC(),
			Evidence:        "已核验维保标签",
			NetworkVerified: false,
		}},
	})
	order = f.transition(t, order, "submit-acceptance", f.token, domain.WorkOrderCommand{})
	order = f.transition(t, order, "accept", f.acceptor, domain.WorkOrderCommand{Reason: "核验归档"})
	if order.State != domain.MountCompleted {
		t.Fatalf("expected completed order, got %s", order.State)
	}
}

func TestWorkOrderNotificationsAndOneClickApprove(t *testing.T) {
	f := newMountFixture(t, 1, 1)
	_, _, creatorTok := createWorkOrderActor(t, f, "role-notif-create", "通知发起人", "notif-creator", "read", "plan", "submit", "change")
	_, _, approverTok := createWorkOrderActor(t, f, "role-notif-approve", "通知审批人", "notif-approver", "read", "approve", "change")
	execUser, _, execTok := createWorkOrderActor(t, f, "role-notif-exec", "通知执行人", "notif-exec", "read", "execute", "change")

	wf := receivingOK[domain.WorkflowTemplate](t, f.app, "POST", "/work-orders/workflow-templates", f.token, domain.WorkflowTemplateCommand{
		Code:         "notif-flow",
		Name:         "通知闭环测试流",
		TaskTypes:    []string{domain.TaskDeviceMount},
		ApprovalMode: "single",
		ApprovalSteps: []domain.WorkflowStepDefinition{
			{StepOrder: 1, StepName: "执行确认", Mode: "single", ApproverRoles: []string{"role-notif-approve"}},
		},
		AutoExecute: true,
	})

	order := receivingOK[domain.MountOrder](t, f.app, "POST", "/work-orders", creatorTok, domain.WorkOrderCommand{
		Title:              "通知一键批准测试工单",
		WorkflowTemplateID: &wf.ID,
		Tasks: []domain.WorkOrderTaskInput{{
			TaskType:   domain.TaskDeviceMount,
			StageOrder: 1,
			Sequence:   1,
			Title:      "Wave 1 上架",
			AssigneeID: &execUser.ID,
			Payload:    domain.MountTaskPayload{Items: []domain.MountTarget{f.target(0, 0, 1, "10.41.0.10")}},
		}},
	})

	// Submit triggers persistent notification to approver without requiring LDAP permission.
	order = f.transition(t, order, "submit", creatorTok, domain.WorkOrderCommand{})

	approverNotifs := receivingOK[domain.NotificationListResult](t, f.app, "GET", "/notifications?unread_only=true", approverTok, nil)
	idx := slices.IndexFunc(approverNotifs.Items, func(n domain.Notification) bool {
		return n.ResourceID != nil && *n.ResourceID == order.ID && n.EventType == domain.NotificationEventApprovalRequired
	})
	if idx < 0 {
		t.Fatalf("expected approval_required notification for approver, got %+v", approverNotifs.Items)
	}
	approvalNotif := approverNotifs.Items[idx]
	if !approvalNotif.ActionRequired || approvalNotif.ActionState != domain.NotificationActionPending {
		t.Fatalf("expected pending action_required notification, got %+v", approvalNotif)
	}

	// Approver clicks "one-click approve" (POST /work-orders/:id/approve using version & order_id).
	order = f.transition(t, order, "approve", approverTok, domain.WorkOrderCommand{Reason: "通知中心一键批准"})
	if order.State != domain.MountExecuting {
		t.Fatalf("expected executing after one-click approve, got %s", order.State)
	}

	// Approver's notification must now be resolved!
	approverAll := receivingOK[domain.NotificationListResult](t, f.app, "GET", "/notifications", approverTok, nil)
	resolvedIdx := slices.IndexFunc(approverAll.Items, func(n domain.Notification) bool { return n.ID == approvalNotif.ID })
	if resolvedIdx < 0 || approverAll.Items[resolvedIdx].ActionState != domain.NotificationActionResolved {
		t.Fatalf("expected approval notification marked resolved, got %+v", approverAll.Items)
	}

	// Creator receives work_order.approved; Executor receives work_order.execution_assigned.
	creatorNotifs := receivingOK[domain.NotificationListResult](t, f.app, "GET", "/notifications", creatorTok, nil)
	if !slices.ContainsFunc(creatorNotifs.Items, func(n domain.Notification) bool {
		return n.ResourceID != nil && *n.ResourceID == order.ID && n.EventType == domain.NotificationEventApproved
	}) {
		t.Fatalf("expected approved notification for creator, got %+v", creatorNotifs.Items)
	}

	execNotifs := receivingOK[domain.NotificationListResult](t, f.app, "GET", "/notifications", execTok, nil)
	if !slices.ContainsFunc(execNotifs.Items, func(n domain.Notification) bool {
		return n.ResourceID != nil && *n.ResourceID == order.ID && n.EventType == domain.NotificationEventExecutionAssigned
	}) {
		t.Fatalf("expected execution_assigned notification for assignee, got %+v", execNotifs.Items)
	}

	// Mark single read & read-all endpoints work for ordinary users.
	if len(creatorNotifs.Items) > 0 {
		expectCode(t, receivingRequest(t, f.app, "PATCH", "/notifications/"+creatorNotifs.Items[0].ID.String()+"/read", creatorTok, "", nil), 200, response.CodeSuccess)
	}
	expectCode(t, receivingRequest(t, f.app, "POST", "/notifications/read-all", execTok, "", nil), 200, response.CodeSuccess)
	afterReadAll := receivingOK[domain.NotificationListResult](t, f.app, "GET", "/notifications?unread_only=true", execTok, nil)
	if afterReadAll.UnreadCount != 0 {
		t.Fatalf("expected 0 unread notifications after read-all, got %d", afterReadAll.UnreadCount)
	}
}

func TestWorkOrderDeviceFiltersAndPerspectiveDetail(t *testing.T) {
	f := newMountFixture(t, 2, 2)
	_, _, approverTok := createWorkOrderActor(t, f, "role-ux-approve", "变更审核岗", "ux-approver", "read", "approve", "change")

	// 1. In-stock filter by warehouse_id & search by SN returns rich device options (manufacturer + hardware).
	stockOpts := receivingOK[response.PageData[domain.MountDeviceOption]](
		t,
		f.app,
		"GET",
		"/work-orders/options/devices?task_type=device.mount&warehouse_id="+f.warehouse.ID.String()+"&search=MOUNT-001",
		f.token,
		nil,
	)
	if stockOpts.Total != 1 || stockOpts.Items[0].SerialNumber != "MOUNT-001" {
		t.Fatalf("expected 1 device matching warehouse + SN search, got total=%d items=%+v", stockOpts.Total, stockOpts.Items)
	}
	if stockOpts.Items[0].ModelName == "" || stockOpts.Items[0].ManufacturerName == "" {
		t.Fatalf("expected manufacturer_name and model_name populated, got %+v", stockOpts.Items[0])
	}

	emptyStock := receivingOK[response.PageData[domain.MountDeviceOption]](
		t,
		f.app,
		"GET",
		"/work-orders/options/devices?task_type=device.mount&warehouse_id="+uuid.NewString(),
		f.token,
		nil,
	)
	if emptyStock.Total != 0 {
		t.Fatalf("expected 0 devices for non-matching warehouse_id, got %d", emptyStock.Total)
	}

	// 2. Mount device 0 into rack 0 so it becomes in_service, then test rack_id + security_zone_id filters.
	mountOrd := receivingOK[domain.MountOrder](t, f.app, "POST", "/work-orders", f.token, domain.WorkOrderCommand{
		Title: "测试前置上架单",
		Tasks: []domain.WorkOrderTaskInput{{
			TaskType:   domain.TaskDeviceMount,
			StageOrder: 1,
			Sequence:   1,
			Title:      "Wave 1 上架",
			Payload:    domain.MountTaskPayload{Items: []domain.MountTarget{f.target(0, 0, 1, "10.41.0.21")}},
		}},
	})
	mountOrd = f.transition(t, mountOrd, "submit", f.token, domain.WorkOrderCommand{})
	mountOrd = f.transition(t, mountOrd, "approve", f.approver, domain.WorkOrderCommand{})
	if mountOrd.State == domain.MountApproved {
		mountOrd = f.transition(t, mountOrd, "start", f.token, domain.WorkOrderCommand{})
	}
	did0 := f.devices[0].ID
	mountOrd = f.transition(t, mountOrd, "execution", f.token, domain.WorkOrderCommand{
		Facts: []domain.WorkOrderFactInput{{
			TaskID: mountOrd.Tasks[0].ID, DeviceID: &did0, SubjectKey: did0.String(),
			Outcome: "installed", EffectiveAt: time.Now().UTC(), Evidence: "上架完成", NetworkVerified: true,
		}},
	})
	mountOrd = f.transition(t, mountOrd, "submit-acceptance", f.token, domain.WorkOrderCommand{})
	f.transition(t, mountOrd, "accept", f.acceptor, domain.WorkOrderCommand{Reason: "归档"})

	inRack0 := receivingOK[response.PageData[domain.MountDeviceOption]](
		t,
		f.app,
		"GET",
		"/work-orders/options/devices?task_type=device.relocate&rack_id="+f.racks[0].String()+"&security_zone_id="+f.zone.ID.String(),
		f.token,
		nil,
	)
	if inRack0.Total != 1 || inRack0.Items[0].ID != did0 {
		t.Fatalf("expected mounted device in rack[0] & zone, got total=%d items=%+v", inRack0.Total, inRack0.Items)
	}
	inRack1 := receivingOK[response.PageData[domain.MountDeviceOption]](
		t,
		f.app,
		"GET",
		"/work-orders/options/devices?task_type=device.relocate&rack_id="+f.racks[1].String(),
		f.token,
		nil,
	)
	if inRack1.Total != 0 {
		t.Fatalf("expected 0 devices in empty rack[1], got %d", inRack1.Total)
	}

	// 2b. Both work-order rack units and locations rack units return enriched device_label (model + SN) for occupied U slots.
	woUnits := receivingOK[[]domain.RackUnitSlot](t, f.app, "GET", "/work-orders/options/racks/"+f.racks[0].String()+"/units", f.token, nil)
	woU1 := slices.IndexFunc(woUnits, func(u domain.RackUnitSlot) bool { return u.Unit == 1 })
	if woU1 < 0 || !strings.Contains(woUnits[woU1].DeviceLabel, "MOUNT-001") {
		t.Fatalf("expected work-order rack unit 1 to include enriched device_label with SN, got %+v", woUnits[:min(2, len(woUnits))])
	}
	locUnits := receivingOK[domain.RackUnitView](t, f.app, "GET", "/locations/nodes/"+f.racks[0].String()+"/units", f.token, nil)
	locU1 := slices.IndexFunc(locUnits.Units, func(u domain.RackUnit) bool { return u.Unit == 1 })
	if locU1 < 0 || !strings.Contains(locUnits.Units[locU1].DeviceLabel, "MOUNT-001") {
		t.Fatalf("expected location rack unit 1 to include enriched device_label with SN, got unit1=%+v", locUnits.Units[max(0, locU1)])
	}

	// 2c. Lazy hierarchical cascading query (datacenter -> building -> room -> rack by room_id).
	dcs := receivingOK[response.PageData[domain.MountRackOption]](t, f.app, "GET", "/work-orders/options/racks?level=datacenter&page_size=20", f.token, nil)
	if len(dcs.Items) == 0 {
		t.Fatal("expected at least 1 datacenter from lazy level=datacenter query")
	}
	bldgs := receivingOK[response.PageData[domain.MountRackOption]](t, f.app, "GET", "/work-orders/options/racks?level=building&parent_id="+dcs.Items[0].ID.String(), f.token, nil)
	if len(bldgs.Items) == 0 {
		t.Fatal("expected at least 1 building from lazy level=building query")
	}
	rooms := receivingOK[response.PageData[domain.MountRackOption]](t, f.app, "GET", "/work-orders/options/racks?level=room&parent_id="+bldgs.Items[0].ID.String(), f.token, nil)
	if len(rooms.Items) == 0 {
		t.Fatal("expected at least 1 room from lazy level=room query")
	}
	roomRacks := receivingOK[response.PageData[domain.MountRackOption]](t, f.app, "GET", "/work-orders/options/racks?room_id="+rooms.Items[0].ID.String(), f.token, nil)
	if len(roomRacks.Items) == 0 || roomRacks.Items[0].DatacenterID == nil || roomRacks.Items[0].RoomID == nil {
		t.Fatalf("expected racks under room with ancestor IDs hydrated, got %+v", roomRacks.Items)
	}

	// 3. Offboard order detail populates warehouse_context, recommended_view, and model+SN summary lines (no DEV-...).
	offboard := receivingOK[domain.MountOrder](t, f.app, "POST", "/work-orders", f.token, domain.WorkOrderCommand{
		Title: "设备退网回库多视角检验",
		Tasks: []domain.WorkOrderTaskInput{{
			TaskType:   domain.TaskDeviceOffboard,
			StageOrder: 1,
			Sequence:   1,
			Title:      "Wave 1 退网下线",
			Payload: domain.OffboardTaskPayload{
				Destination: &domain.AssetLocation{WarehouseID: f.warehouse.ID},
				Items:       []domain.OffboardTarget{{DeviceID: did0}},
			},
		}},
	})
	offboard = f.transition(t, offboard, "submit", f.token, domain.WorkOrderCommand{})
	subDetail := f.detail(t, offboard)
	if subDetail.RecommendedView != "approver" {
		t.Fatalf("expected recommended_view=approver for submitted order, got %q", subDetail.RecommendedView)
	}
	if subDetail.WarehouseContext[f.warehouse.ID] != f.warehouse.Name {
		t.Fatalf("expected warehouse_context[%s]=%q, got %+v", f.warehouse.ID, f.warehouse.Name, subDetail.WarehouseContext)
	}
	if len(subDetail.Preview.Tasks) == 0 || len(subDetail.Preview.Tasks[0].SummaryLines) == 0 {
		t.Fatalf("expected summary lines on offboard task preview, got %+v", subDetail.Preview)
	}
	summaryLine := subDetail.Preview.Tasks[0].SummaryLines[0]
	if !strings.Contains(summaryLine, "SN: MOUNT-001") || strings.Contains(summaryLine, "DEV-") {
		t.Fatalf("expected summary line to use model + SN instead of DEV- code, got %q", summaryLine)
	}

	offboard = f.transition(t, offboard, "approve", approverTok, domain.WorkOrderCommand{})
	execDetail := f.detail(t, offboard)
	if execDetail.RecommendedView != "executor" {
		t.Fatalf("expected recommended_view=executor for active order, got %q", execDetail.RecommendedView)
	}
}
