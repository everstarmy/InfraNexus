package bootstrap

import (
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"infranexus/internal/core/response"
	"infranexus/internal/domain"
)

func createWorkOrderActor(t *testing.T, f mountFixture, roleCode, roleName, username string, permKinds ...string) (domain.User, domain.Role, string) {
	t.Helper()
	role := managedCreate[domain.Role](t, f.app, f.token, "/api/v1/roles",
		map[string]any{"name": roleName, "code": roleCode})
	grants := make([]string, 0)
	want := make(map[string]bool, len(permKinds))
	for _, k := range permKinds {
		want[k] = true
		if k == "change" {
			grants = append(grants, "work-orders:change")
		}
	}
	for _, route := range domain.MountRoutes() {
		if want[route.Permission] {
			grants = append(grants, domain.APIPermissionCode(route.Method, "/api/v1"+route.Path))
		}
	}
	expectCode(t, assignRolePermissions(t, f.app, f.token, role.ID, permissionIDs(t, f.container, grants...)), 200, response.CodeSuccess)
	user := createLocalUser(t, f.app, f.token, username, map[string]any{"role_ids": []uuid.UUID{role.ID}})
	return user, role, tokenFor(t, f.app, user.Username, "Str0ng!pass")
}

func addUserWithExistingRole(t *testing.T, f mountFixture, roleID uuid.UUID, username string) (domain.User, string) {
	t.Helper()
	user := createLocalUser(t, f.app, f.token, username, map[string]any{"role_ids": []uuid.UUID{roleID}})
	return user, tokenFor(t, f.app, user.Username, "Str0ng!pass")
}

func TestWorkOrderDispatchClaimReassignAndExecutionLock(t *testing.T) {
	f := newMountFixture(t, 1, 1)
	opsUser1, opsRole, opsTok1 := createWorkOrderActor(t, f, "role-dc-ops", "机房现场", "ops-exec-1", "read", "execute", "change")
	opsUser2, opsTok2 := addUserWithExistingRole(t, f, opsRole.ID, "ops-exec-2")
	netUser, _, netTok := createWorkOrderActor(t, f, "role-net-ops", "网络运维", "net-exec-1", "read", "execute", "change")

	// 1. Executors endpoint filters active execute-capable users and respects ?roles= filter.
	allExecs := receivingOK[response.PageData[domain.WorkOrderExecutorOption]](t, f.app, "GET", "/work-orders/options/executors?page_size=100", f.token, nil)
	opsExecs := receivingOK[response.PageData[domain.WorkOrderExecutorOption]](t, f.app, "GET", "/work-orders/options/executors?page_size=100&roles=role-dc-ops", f.token, nil)
	hasID := func(items []domain.WorkOrderExecutorOption, id uuid.UUID) bool {
		return slices.ContainsFunc(items, func(it domain.WorkOrderExecutorOption) bool { return it.ID == id })
	}
	if !hasID(allExecs.Items, opsUser1.ID) || !hasID(allExecs.Items, netUser.ID) {
		t.Fatalf("missing executor options in all list: %+v", allExecs.Items)
	}
	if !hasID(opsExecs.Items, opsUser1.ID) || !hasID(opsExecs.Items, opsUser2.ID) || hasID(opsExecs.Items, netUser.ID) {
		t.Fatalf("role-filtered executors did not match role-dc-ops: %+v", opsExecs.Items)
	}

	// 2. Create 2-wave order: Wave 1 device.mount unassigned in role-dc-ops pool; Wave 2 manual assigned to netUser in role-net-ops.
	order := receivingOK[domain.MountOrder](t, f.app, "POST", "/work-orders", f.token, domain.WorkOrderCommand{
		Title: "双波次派单测试工单",
		Tasks: []domain.WorkOrderTaskInput{
			{
				TaskType:      domain.TaskDeviceMount,
				StageOrder:    1,
				Sequence:      1,
				Title:         "Wave 1 设备上架",
				ExecutorRoles: []string{"role-dc-ops"},
				Payload:       domain.MountTaskPayload{Items: []domain.MountTarget{f.target(0, 0, 1, "10.41.0.10")}},
			},
			{
				TaskType:      domain.TaskGenericManual,
				StageOrder:    2,
				Sequence:      1,
				Title:         "Wave 2 网络核验",
				ExecutorRoles: []string{"role-net-ops"},
				AssigneeID:    &netUser.ID,
				Payload: domain.ManualTaskPayload{
					Items: []domain.ManualChecklistItem{{ItemKey: "ping", Label: "确认网口连通", Required: true}},
				},
			},
		},
	})
	if order.Tasks[0].AssigneeID != nil || order.Tasks[1].AssigneeID == nil || *order.Tasks[1].AssigneeID != netUser.ID {
		t.Fatalf("draft assignments not persisted: %+v", order.Tasks)
	}

	order = f.transition(t, order, "submit", f.token, domain.WorkOrderCommand{})
	order = f.transition(t, order, "approve", f.approver, domain.WorkOrderCommand{})

	wave1ID := order.Tasks[0].ID
	wave2ID := order.Tasks[1].ID

	// 3. Wrong role cannot claim Wave 1 (403).
	expectCode(t, receivingRequest(t, f.app, "POST", mountPath(order)+"/tasks/"+wave1ID.String()+"/claim", netTok, uuid.NewString(),
		domain.WorkOrderCommand{ExpectedVersion: order.Version}), 403, response.CodePermissionDenied)

	// 4. Concurrent claim on Wave 1: exactly one role-dc-ops user succeeds, the other gets 409.
	var claimRes [2]apiResult
	var wg sync.WaitGroup
	gate := make(chan struct{})
	claimTokens := [2]string{opsTok1, opsTok2}
	for i := range 2 {
		wg.Go(func() {
			<-gate
			claimRes[i] = receivingRequest(t, f.app, "POST", mountPath(order)+"/tasks/"+wave1ID.String()+"/claim", claimTokens[i], uuid.NewString(),
				domain.WorkOrderCommand{ExpectedVersion: order.Version})
		})
	}
	close(gate)
	wg.Wait()
	winIdx, loseIdx := 0, 1
	if claimRes[1].Status == 200 {
		winIdx, loseIdx = 1, 0
	}
	expectCode(t, claimRes[winIdx], 200, response.CodeSuccess)
	expectCode(t, claimRes[loseIdx], 409, response.CodeResourceConflict)
	order = decode[domain.MountOrder](t, claimRes[winIdx].Data)

	winnerTok, loserTok := claimTokens[winIdx], claimTokens[loseIdx]
	loserID := opsUser2.ID
	if loseIdx == 0 {
		loserID = opsUser1.ID
	}

	// 5. Locked execution: non-assignee ops user cannot record facts on Wave 1 (403).
	did := f.devices[0].ID
	now := time.Now().UTC()
	expectCode(t, receivingRequest(t, f.app, "POST", mountPath(order)+"/execution", loserTok, uuid.NewString(),
		domain.WorkOrderCommand{
			ExpectedVersion: order.Version,
			Facts: []domain.WorkOrderFactInput{{
				TaskID: wave1ID, DeviceID: &did, SubjectKey: did.String(), Outcome: "installed",
				EffectiveAt: now, Evidence: "未认领人越权操作", NetworkVerified: true,
			}},
		}), 403, response.CodePermissionDenied)

	// 6. Winner releases task back to role pool via self-assign (assignee_id: null).
	order = f.transition(t, order, "assign", winnerTok, domain.WorkOrderCommand{
		Reason:      "换班释放回角色池",
		Assignments: []domain.WorkOrderTaskAssignmentInput{{TaskID: wave1ID, AssigneeID: nil}},
	})
	if order.Tasks[0].AssigneeID != nil {
		t.Fatalf("expected assignee cleared after release, got %v", order.Tasks[0].AssigneeID)
	}

	// 7. Unassigned task allows matching-role member (loserTok) to execute directly and auto-claims assignee_id.
	order = f.transition(t, order, "execution", loserTok, domain.WorkOrderCommand{
		Facts: []domain.WorkOrderFactInput{{
			TaskID: wave1ID, DeviceID: &did, SubjectKey: did.String(), Outcome: "installed",
			EffectiveAt: now, Evidence: "现场已完成上架与加电", NetworkVerified: true,
		}},
	})
	if order.Tasks[0].AssigneeID == nil || *order.Tasks[0].AssigneeID != loserID || order.Tasks[0].State != domain.TaskCompleted {
		t.Fatalf("expected auto-claim to %s and completion on Wave 1, got %+v", loserID, order.Tasks[0])
	}

	// 8. Wave 2 assigned to netUser -> ops user cannot execute (403), netUser executes & submits acceptance.
	expectCode(t, receivingRequest(t, f.app, "POST", mountPath(order)+"/execution", loserTok, uuid.NewString(),
		domain.WorkOrderCommand{
			ExpectedVersion: order.Version,
			Facts: []domain.WorkOrderFactInput{{
				TaskID: wave2ID, SubjectKey: "ping", Outcome: "completed", EffectiveAt: now, Evidence: "越权执行",
			}},
		}), 403, response.CodePermissionDenied)

	order = f.transition(t, order, "execution", netTok, domain.WorkOrderCommand{
		Facts: []domain.WorkOrderFactInput{{
			TaskID: wave2ID, SubjectKey: "ping", Outcome: "completed", EffectiveAt: now, Evidence: "网口连通测试正常",
		}},
	})
	if order.Tasks[1].State != domain.TaskCompleted {
		t.Fatalf("expected Wave 2 completed, got %s", order.Tasks[1].State)
	}
}

func TestWorkOrderAcceptanceRolesAntiSelfAcceptAndScopes(t *testing.T) {
	f := newMountFixture(t, 1, 1)
	opsUser, _, opsTok := createWorkOrderActor(t, f, "role-ops-scope", "执行工程师", "scope-exec", "read", "execute", "change", "accept")
	_, _, qaTok := createWorkOrderActor(t, f, "role-qa-scope", "专职验收员", "scope-qa", "read", "accept", "change")

	// Template with specific approver role & acceptor role.
	tpl := receivingOK[domain.WorkflowTemplate](t, f.app, "POST", "/work-orders/workflow-templates", f.token,
		domain.WorkflowTemplateCommand{
			Code:          "scoped-dispatch-flow",
			Name:          "派单待办与验收闭环模板",
			TaskTypes:     []string{domain.TaskDeviceMount},
			ApprovalMode:  "single",
			ApprovalSteps: []domain.WorkflowStepDefinition{{StepOrder: 1, StepName: "资源审批", Mode: "single", ApproverRoles: []string{"mount-approver"}}},
			AcceptorRoles: []string{"role-qa-scope"},
			DefaultTasks: []domain.WorkflowDefaultTask{{
				TaskType:      domain.TaskDeviceMount,
				StageOrder:    1,
				Title:         "上架子任务",
				ExecutorRoles: []string{"role-ops-scope"},
			}},
		})

	order := receivingOK[domain.MountOrder](t, f.app, "POST", "/work-orders", f.token, domain.WorkOrderCommand{
		Title:              "待办视图全生命周期",
		WorkflowTemplateID: &tpl.ID,
		Tasks: []domain.WorkOrderTaskInput{{
			TaskType:      domain.TaskDeviceMount,
			StageOrder:    1,
			Sequence:      1,
			Title:         "上架子任务",
			ExecutorRoles: []string{"role-ops-scope"},
			AssigneeID:    &opsUser.ID,
			Payload:       domain.MountTaskPayload{Items: []domain.MountTarget{f.target(0, 0, 1, "10.41.0.10")}},
		}},
	})

	containsOrder := func(tok, scope string) bool {
		page := receivingOK[response.PageData[domain.MountOrder]](t, f.app, "GET", "/work-orders?page_size=50&scope="+scope, tok, nil)
		return slices.ContainsFunc(page.Items, func(it domain.MountOrder) bool { return it.ID == order.ID })
	}

	if !containsOrder(f.token, "my_created") || containsOrder(opsTok, "my_created") {
		t.Fatal("my_created scope mismatch")
	}

	order = f.transition(t, order, "submit", f.token, domain.WorkOrderCommand{})
	if !containsOrder(f.approver, "my_approval") || containsOrder(f.token, "my_approval") || containsOrder(opsTok, "my_approval") {
		t.Fatal("my_approval scope mismatch while submitted")
	}

	order = f.transition(t, order, "approve", f.approver, domain.WorkOrderCommand{})
	if containsOrder(f.approver, "my_approval") || !containsOrder(opsTok, "my_execution") || containsOrder(qaTok, "my_execution") {
		t.Fatal("my_execution scope mismatch while executing")
	}

	for _, tc := range []struct {
		offset time.Duration
		want   bool
	}{{25 * time.Hour, false}, {-time.Minute, false}, {time.Hour, true}} {
		err := f.container.DB.Model(&domain.MountOrder{}).Where("id = ?", order.ID).
			UpdateColumn("reservation_expires_at", time.Now().UTC().Add(tc.offset)).Error
		if err != nil {
			t.Fatal(err)
		}
		if containsOrder(opsTok, "expiring_reservations") != tc.want {
			t.Fatalf("unexpected expiring reservations for offset %s", tc.offset)
		}
	}

	did := f.devices[0].ID
	order = f.transition(t, order, "execution", opsTok, domain.WorkOrderCommand{
		Facts: []domain.WorkOrderFactInput{{
			TaskID: order.Tasks[0].ID, DeviceID: &did, SubjectKey: did.String(), Outcome: "installed",
			EffectiveAt: time.Now().UTC(), Evidence: "已完成上架", NetworkVerified: true,
		}},
	})
	order = f.transition(t, order, "submit-acceptance", opsTok, domain.WorkOrderCommand{})

	// Verify my_acceptance excludes executor opsTok and non-matching f.acceptor, but includes qaTok.
	if containsOrder(opsTok, "my_acceptance") || containsOrder(f.acceptor, "my_acceptance") || !containsOrder(qaTok, "my_acceptance") {
		t.Fatal("my_acceptance scope mismatch while acceptance_pending")
	}

	// Anti-self-acceptance blocks executor opsTok (403) even though opsTok holds work-orders:accept.
	expectCode(t, receivingRequest(t, f.app, "POST", mountPath(order)+"/accept", opsTok, uuid.NewString(),
		domain.WorkOrderCommand{ExpectedVersion: order.Version}), 403, response.CodePermissionDenied)

	// Unmatched acceptor role f.acceptor also blocked (403).
	expectCode(t, receivingRequest(t, f.app, "POST", mountPath(order)+"/accept", f.acceptor, uuid.NewString(),
		domain.WorkOrderCommand{ExpectedVersion: order.Version}), 403, response.CodePermissionDenied)

	// Authorized QA acceptor succeeds (200).
	order = f.transition(t, order, "accept", qaTok, domain.WorkOrderCommand{Reason: "QA 核验无误"})
	if order.State != domain.MountCompleted {
		t.Fatalf("expected order completed by qaTok, got %s", order.State)
	}
}
