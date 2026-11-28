package bootstrap

import (
	"testing"
	"time"

	"github.com/google/uuid"

	"infranexus/internal/core/response"
	"infranexus/internal/domain"
	"infranexus/internal/repository"
	"infranexus/internal/service"
)

func createApproverWithRole(t *testing.T, f mountFixture, roleCode, roleName, username string) (domain.Role, string) {
	t.Helper()
	role := managedCreate[domain.Role](t, f.app, f.token, "/api/v1/roles",
		map[string]any{"name": roleName, "code": roleCode})
	grants := make([]string, 0)
	for _, route := range domain.MountRoutes() {
		if route.Permission == "approve" || route.Permission == "read" {
			grants = append(grants, domain.APIPermissionCode(route.Method, "/api/v1"+route.Path))
		}
	}
	expectCode(t, assignRolePermissions(t, f.app, f.token, role.ID, permissionIDs(t, f.container, grants...)), 200, response.CodeSuccess)
	user := createLocalUser(t, f.app, f.token, username, map[string]any{"role_ids": []uuid.UUID{role.ID}})
	return role, tokenFor(t, f.app, user.Username, "Str0ng!pass")
}

func TestWorkflowTemplatesLifecycleAndPermissions(t *testing.T) {
	f := newMountFixture(t, 1, 1)

	// 1. Authorized listing includes builtin default-standard template.
	page := receivingOK[response.PageData[domain.WorkflowTemplate]](t, f.app, "GET", "/work-orders/workflow-templates?include_disabled=true", f.token, nil)
	var builtin *domain.WorkflowTemplate
	for i := range page.Items {
		if page.Items[i].Code == domain.DefaultWorkflowTemplateCode {
			builtin = &page.Items[i]
			break
		}
	}
	if builtin == nil || !builtin.IsBuiltin || builtin.Version < 1 {
		t.Fatalf("missing builtin default-standard template: %+v", page.Items)
	}

	// 2. Builtin template cannot be updated, disabled, or deleted.
	expectCode(t, receivingRequest(t, f.app, "PUT", "/work-orders/workflow-templates/"+builtin.ID.String(), f.token, uuid.NewString(),
		domain.WorkflowTemplateCommand{
			ExpectedVersion: builtin.Version,
			Code:            builtin.Code,
			Name:            "尝试篡改内置模板",
			TaskTypes:       []string{domain.TaskDeviceMount},
			ApprovalMode:    "none",
		}), 403, response.CodePermissionDenied)
	expectCode(t, receivingRequest(t, f.app, "PATCH", "/work-orders/workflow-templates/"+builtin.ID.String()+"/status", f.token, uuid.NewString(),
		domain.WorkflowTemplateStatusCommand{ExpectedVersion: builtin.Version, IsEnabled: false}), 403, response.CodePermissionDenied)
	expectCode(t, receivingRequest(t, f.app, "DELETE", "/work-orders/workflow-templates/"+builtin.ID.String(), f.token, uuid.NewString(), nil),
		403, response.CodePermissionDenied)

	// 3. Account without workflow:manage permission is rejected (403).
	expectCode(t, receivingRequest(t, f.app, "POST", "/work-orders/workflow-templates", f.approver, uuid.NewString(),
		domain.WorkflowTemplateCommand{
			Code:         "unauth-tpl",
			Name:         "未授权",
			TaskTypes:    []string{domain.TaskDeviceMount},
			ApprovalMode: "none",
		}), 403, response.CodePermissionDenied)

	// 4. Create custom workflow template with preset blueprint.
	created := receivingOK[domain.WorkflowTemplate](t, f.app, "POST", "/work-orders/workflow-templates", f.token,
		domain.WorkflowTemplateCommand{
			Code:         "rack-mount-blueprint",
			Name:         "标准上架蓝图流程",
			Description:  "限定上架及人工复核",
			TaskTypes:    []string{domain.TaskDeviceMount, domain.TaskGenericManual},
			ApprovalMode: "single",
			ApprovalSteps: []domain.WorkflowStepDefinition{
				{StepOrder: 1, StepName: "资源初审", Mode: "single", ApproverRoles: []string{"mount-approver"}},
			},
			DefaultTasks: []domain.WorkflowDefaultTask{
				{TaskType: domain.TaskDeviceMount, StageOrder: 1, Title: "服务器上架"},
				{
					TaskType: domain.TaskGenericManual, StageOrder: 2, Title: "上电巡检",
					Instructions: "检查电源双路", Items: []domain.ManualChecklistItem{{Label: "双电源在线", Required: true}},
				},
			},
		})
	if created.Version != 1 || created.IsBuiltin || !created.IsEnabled || len(created.DefaultTasks) != 2 {
		t.Fatalf("unexpected created workflow template: %+v", created)
	}

	// 5. Update with stale version -> 409; valid update succeeds.
	expectCode(t, receivingRequest(t, f.app, "PUT", "/work-orders/workflow-templates/"+created.ID.String(), f.token, uuid.NewString(),
		domain.WorkflowTemplateCommand{
			ExpectedVersion: 99,
			Name:            "冲突版本",
			TaskTypes:       []string{domain.TaskDeviceMount},
			ApprovalMode:    "single",
			ApprovalSteps:   created.ApprovalSteps,
		}), 409, response.CodeResourceConflict)
	updated := receivingOK[domain.WorkflowTemplate](t, f.app, "PUT", "/work-orders/workflow-templates/"+created.ID.String(), f.token,
		domain.WorkflowTemplateCommand{
			ExpectedVersion: created.Version,
			Name:            "标准上架蓝图流程 v2",
			TaskTypes:       created.TaskTypes,
			ApprovalMode:    created.ApprovalMode,
			ApprovalSteps:   created.ApprovalSteps,
			DefaultTasks:    created.DefaultTasks,
		})
	if updated.Version != created.Version+1 || updated.Name != "标准上架蓝图流程 v2" {
		t.Fatalf("unexpected updated workflow template: %+v", updated)
	}

	// 6. Toggle status disables/enables selector visibility.
	disabled := receivingOK[domain.WorkflowTemplate](t, f.app, "PATCH", "/work-orders/workflow-templates/"+updated.ID.String()+"/status", f.token,
		domain.WorkflowTemplateStatusCommand{ExpectedVersion: updated.Version, IsEnabled: false})
	if disabled.IsEnabled {
		t.Fatal("expected template to be disabled")
	}
	enabledList := receivingOK[[]domain.WorkflowTemplate](t, f.app, "GET", "/work-orders/workflows", f.token, nil)
	for _, item := range enabledList {
		if item.ID == disabled.ID {
			t.Fatalf("disabled template leaked into active workflow selector: %+v", item)
		}
	}
	reEnabled := receivingOK[domain.WorkflowTemplate](t, f.app, "PATCH", "/work-orders/workflow-templates/"+disabled.ID.String()+"/status", f.token,
		domain.WorkflowTemplateStatusCommand{ExpectedVersion: disabled.Version, IsEnabled: true})

	// 7. Create an order referencing the custom template -> delete is blocked (409), while unreferenced delete succeeds.
	_ = receivingOK[domain.MountOrder](t, f.app, "POST", "/work-orders", f.token, domain.WorkOrderCommand{
		Title:              "引用模板工单",
		WorkflowTemplateID: &reEnabled.ID,
		Tasks:              []domain.WorkOrderTaskInput{mountTaskInput("上架", []domain.MountTarget{f.target(0, 0, 1, "10.41.0.10")})},
	})
	expectCode(t, receivingRequest(t, f.app, "DELETE", "/work-orders/workflow-templates/"+reEnabled.ID.String(), f.token, uuid.NewString(), nil),
		409, response.CodeResourceConflict)

	unreferenced := receivingOK[domain.WorkflowTemplate](t, f.app, "POST", "/work-orders/workflow-templates", f.token,
		domain.WorkflowTemplateCommand{
			Code:         "temp-workflow",
			Name:         "临时模板",
			TaskTypes:    []string{domain.TaskGenericManual},
			ApprovalMode: "none",
		})
	delRes := receivingOK[map[string]bool](t, f.app, "DELETE", "/work-orders/workflow-templates/"+unreferenced.ID.String(), f.token, nil)
	if !delRes["deleted"] {
		t.Fatalf("expected deleted=true, got %+v", delRes)
	}
}

func TestMultiStepApprovalEagerReservationAndAutoExecute(t *testing.T) {
	f := newMountFixture(t, 2, 1)
	_, approverA := createApproverWithRole(t, f, "role-ops", "运维主管", "ops-approver")
	_, approverB := createApproverWithRole(t, f, "role-net", "网络审批", "net-approver")

	tpl := receivingOK[domain.WorkflowTemplate](t, f.app, "POST", "/work-orders/workflow-templates", f.token,
		domain.WorkflowTemplateCommand{
			Code:         "two-step-cosign",
			Name:         "两步会签自动执行流",
			TaskTypes:    []string{domain.TaskDeviceMount},
			ApprovalMode: "all",
			ApprovalSteps: []domain.WorkflowStepDefinition{
				{StepOrder: 1, StepName: "资源初审", Mode: "single", ApproverRoles: []string{"mount-approver"}},
				{StepOrder: 2, StepName: "运维与网络会签", Mode: "all", ApproverRoles: []string{"role-ops", "role-net"}},
			},
			AutoExecute: true,
			AutoAccept:  false,
		})

	order := receivingOK[domain.MountOrder](t, f.app, "POST", "/work-orders", f.token, domain.WorkOrderCommand{
		Title:              "主两步会签工单",
		WorkflowTemplateID: &tpl.ID,
		Tasks:              []domain.WorkOrderTaskInput{mountTaskInput("主上架", []domain.MountTarget{f.target(0, 0, 1, "10.41.0.10")})},
	})
	competing := receivingOK[domain.MountOrder](t, f.app, "POST", "/work-orders", f.token, domain.WorkOrderCommand{
		Title:              "竞争同槽位工单",
		WorkflowTemplateID: &tpl.ID,
		Tasks:              []domain.WorkOrderTaskInput{mountTaskInput("竞争上架", []domain.MountTarget{f.target(1, 0, 1, "10.41.0.10")})},
	})

	order = f.transition(t, order, "submit", f.token, domain.WorkOrderCommand{})
	competing = f.transition(t, competing, "submit", f.token, domain.WorkOrderCommand{})

	// Submitter (even admin f.token) cannot approve their own order.
	expectCode(t, receivingRequest(t, f.app, "POST", mountPath(order)+"/approve", f.token, uuid.NewString(),
		domain.WorkOrderCommand{ExpectedVersion: order.Version}), 403, response.CodePermissionDenied)

	// Step 1 approval reserves resources eagerly while order remains submitted.
	order = f.transition(t, order, "approve", f.approver, domain.WorkOrderCommand{Reason: "初审通过并预占"})
	if order.State != domain.MountSubmitted || order.ReservedAt == nil || order.ReservationExpiresAt == nil {
		t.Fatalf("expected submitted + reserved after step 1, got state=%s reserved=%v exp=%v", order.State, order.ReservedAt, order.ReservationExpiresAt)
	}
	if f.count(t, "dc_rack_unit_allocation", "order_id", order.ID) != 2 ||
		f.count(t, "ipam_allocation", "order_id", order.ID) != 1 ||
		f.count(t, "ast_ticket_device_claim", "order_id", order.ID) != 1 {
		t.Fatal("step 1 approval did not lock resource reservations eagerly")
	}

	// Competing order fails Step-1 approval with 409 conflict.
	expectCode(t, receivingRequest(t, f.app, "POST", mountPath(competing)+"/approve", f.approver, uuid.NewString(),
		domain.WorkOrderCommand{ExpectedVersion: competing.Version}), 409, response.CodeResourceConflict)

	// Renew works while in submitted state with active Step-1 reservation.
	order = f.transition(t, order, "renew", f.approver, domain.WorkOrderCommand{Reason: "会签周期延长预占"})

	// Wrong role fails Step 2 (403).
	expectCode(t, receivingRequest(t, f.app, "POST", mountPath(order)+"/approve", f.approver, uuid.NewString(),
		domain.WorkOrderCommand{ExpectedVersion: order.Version}), 403, response.CodePermissionDenied)

	// Step 2 first signature (approverA / role-ops) keeps order submitted; duplicate vote by approverA is 409.
	order = f.transition(t, order, "approve", approverA, domain.WorkOrderCommand{Reason: "运维同意"})
	if order.State != domain.MountSubmitted {
		t.Fatalf("expected order to remain submitted after 1/2 cosign votes, got %s", order.State)
	}
	expectCode(t, receivingRequest(t, f.app, "POST", mountPath(order)+"/approve", approverA, uuid.NewString(),
		domain.WorkOrderCommand{ExpectedVersion: order.Version}), 409, response.CodeResourceConflict)

	// Step 2 second signature (approverB / role-net) completes approval and auto_execute transitions straight to executing.
	order = f.transition(t, order, "approve", approverB, domain.WorkOrderCommand{Reason: "网络同意"})
	if order.State != domain.MountExecuting || order.StartedAt == nil {
		t.Fatalf("expected auto_execute to enter executing immediately, got state=%s started=%v", order.State, order.StartedAt)
	}
	detail := f.detail(t, order)
	if detail.Tasks[0].State != domain.TaskReady || len(detail.ApprovalSteps) != 2 || len(detail.ApprovalSteps[1].Decisions) != 2 {
		t.Fatalf("unexpected executing detail or decisions: task=%s steps=%+v", detail.Tasks[0].State, detail.ApprovalSteps)
	}
}

func TestStep2RejectWithdrawAndExpireReleaseStep1Reservations(t *testing.T) {
	f := newMountFixture(t, 2, 1)
	_, approverOps := createApproverWithRole(t, f, "role-ops-r", "复审运维", "ops-r")

	tpl := receivingOK[domain.WorkflowTemplate](t, f.app, "POST", "/work-orders/workflow-templates", f.token,
		domain.WorkflowTemplateCommand{
			Code:         "two-step-release",
			Name:         "两步释放测试流",
			TaskTypes:    []string{domain.TaskDeviceMount},
			ApprovalMode: "single",
			ApprovalSteps: []domain.WorkflowStepDefinition{
				{StepOrder: 1, StepName: "资源预审", Mode: "single", ApproverRoles: []string{"mount-approver"}},
				{StepOrder: 2, StepName: "运维终审", Mode: "single", ApproverRoles: []string{"role-ops-r"}},
			},
		})

	// Case A: Step-2 reject releases Step-1 reservations so competing order can proceed.
	orderA := receivingOK[domain.MountOrder](t, f.app, "POST", "/work-orders", f.token, domain.WorkOrderCommand{
		Title: "驳回释放", WorkflowTemplateID: &tpl.ID,
		Tasks: []domain.WorkOrderTaskInput{mountTaskInput("上架A", []domain.MountTarget{f.target(0, 0, 1, "10.41.0.10")})},
	})
	orderB := receivingOK[domain.MountOrder](t, f.app, "POST", "/work-orders", f.token, domain.WorkOrderCommand{
		Title: "候补工单", WorkflowTemplateID: &tpl.ID,
		Tasks: []domain.WorkOrderTaskInput{mountTaskInput("上架B", []domain.MountTarget{f.target(1, 0, 1, "10.41.0.10")})},
	})
	orderA = f.transition(t, orderA, "submit", f.token, domain.WorkOrderCommand{})
	orderA = f.transition(t, orderA, "approve", f.approver, domain.WorkOrderCommand{})
	orderA = f.transition(t, orderA, "reject", approverOps, domain.WorkOrderCommand{Reason: "窗口冲突驳回"})
	if orderA.State != domain.MountRejected || orderA.ReservedAt != nil ||
		f.count(t, "dc_rack_unit_allocation", "order_id", orderA.ID) != 0 ||
		f.count(t, "ipam_allocation", "order_id", orderA.ID) != 0 ||
		f.count(t, "ast_ticket_device_claim", "order_id", orderA.ID) != 0 {
		t.Fatalf("step-2 reject failed to release step-1 reservations: %+v", orderA)
	}

	// Case B: Post-Step-1 withdraw releases Step-1 reservations and returns to draft.
	orderB = f.transition(t, orderB, "submit", f.token, domain.WorkOrderCommand{})
	orderB = f.transition(t, orderB, "approve", f.approver, domain.WorkOrderCommand{})
	orderB = f.transition(t, orderB, "withdraw", f.token, domain.WorkOrderCommand{})
	if orderB.State != domain.MountDraft || orderB.ReservedAt != nil ||
		f.count(t, "dc_rack_unit_allocation", "order_id", orderB.ID) != 0 ||
		f.count(t, "ast_ticket_device_claim", "order_id", orderB.ID) != 0 {
		t.Fatalf("withdraw after step-1 reserve failed to release reservations: %+v", orderB)
	}

	// Case C: Expire releases submitted+reserved order reservations back to draft.
	orderB = f.transition(t, orderB, "submit", f.token, domain.WorkOrderCommand{})
	orderB = f.transition(t, orderB, "approve", f.approver, domain.WorkOrderCommand{})
	if err := f.container.DB.Model(&domain.MountOrder{}).Where("id = ?", orderB.ID).
		Update("reservation_expires_at", time.Now().Add(-time.Minute)).Error; err != nil {
		t.Fatal(err)
	}
	svc := service.NewMountService(repository.NewMountRepository(f.container.DB), repository.NewManagedUnitOfWork(f.container.DB),
		repository.NewLocationInventoryRepository(f.container.DB), repository.NewAddressPoolRepository(f.container.DB))
	if err := svc.Expire(t.Context()); err != nil {
		t.Fatal(err)
	}
	if expired := f.detail(t, orderB); expired.State != domain.MountDraft || expired.ReservedAt != nil ||
		f.count(t, "dc_rack_unit_allocation", "order_id", orderB.ID) != 0 ||
		f.count(t, "ast_ticket_device_claim", "order_id", orderB.ID) != 0 {
		t.Fatalf("expiry did not release submitted+reserved order: %+v", expired)
	}
}

func TestZeroApprovalAndAutoTransitions(t *testing.T) {
	f := newMountFixture(t, 1, 1)
	tpl := receivingOK[domain.WorkflowTemplate](t, f.app, "POST", "/work-orders/workflow-templates", f.token,
		domain.WorkflowTemplateCommand{
			Code:         "zero-approval-auto",
			Name:         "免审批全自动流转",
			TaskTypes:    []string{domain.TaskDeviceMount},
			ApprovalMode: "none",
			AutoExecute:  true,
			AutoAccept:   true,
			DefaultTasks: []domain.WorkflowDefaultTask{{TaskType: domain.TaskDeviceMount, StageOrder: 1, Title: "自动上架"}},
		})

	order := receivingOK[domain.MountOrder](t, f.app, "POST", "/work-orders", f.token, domain.WorkOrderCommand{
		Title:              "免审批直通上架",
		WorkflowTemplateID: &tpl.ID,
		Tasks:              []domain.WorkOrderTaskInput{mountTaskInput("直通上架", []domain.MountTarget{f.target(0, 0, 1, "10.41.0.10")})},
	})
	// Submit enters executing immediately with resources reserved.
	order = f.transition(t, order, "submit", f.token, domain.WorkOrderCommand{})
	if order.State != domain.MountExecuting || order.ReservedAt == nil || order.StartedAt == nil {
		t.Fatalf("expected none+auto_execute submit to enter executing, got state=%s", order.State)
	}
	if f.count(t, "dc_rack_unit_allocation", "order_id", order.ID) != 2 {
		t.Fatal("zero-approval submit did not reserve U slots")
	}

	did := f.devices[0].ID
	order = f.transition(t, order, "execution", f.token, domain.WorkOrderCommand{
		Facts: []domain.WorkOrderFactInput{{
			TaskID: order.Tasks[0].ID, DeviceID: &did, SubjectKey: did.String(), Outcome: "installed",
			EffectiveAt: time.Now().UTC(), Evidence: "已通电并验证链路", NetworkVerified: true,
		}},
	})
	// submit-acceptance triggers auto_accept directly to completed.
	order = f.transition(t, order, "submit-acceptance", f.token, domain.WorkOrderCommand{})
	if order.State != domain.MountCompleted || order.CompletedAt == nil {
		t.Fatalf("expected auto_accept to complete order directly, got state=%s completed=%v", order.State, order.CompletedAt)
	}
	addr := receivingOK[domain.IPAddressView](t, f.app, "GET", "/ipam/subnets/"+f.subnet.ID.String()+"/addresses/10.41.0.10", f.token, nil)
	if addr.AllocationState != "in_use" || addr.Assignment == nil || addr.Assignment.DeviceID != did {
		t.Fatalf("auto_accept did not transition IP to in_use: %+v", addr)
	}
}
