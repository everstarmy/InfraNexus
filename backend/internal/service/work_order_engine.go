package service

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"gorm.io/datatypes"

	coreerrors "infranexus/internal/core/errors"
	"infranexus/internal/core/response"
	"infranexus/internal/domain"
)

const defaultMountReservationTTL = 24 * time.Hour

type workOrderService struct {
	repo      domain.MountRepository
	uow       domain.ManagedUnitOfWork
	inventory domain.LocationInventoryRepository
	pool      domain.AddressPoolRepository
	registry  *TaskRegistry
}

func NewMountService(
	repo domain.MountRepository,
	uow domain.ManagedUnitOfWork,
	inventory domain.LocationInventoryRepository,
	pool domain.AddressPoolRepository,
) domain.MountService {
	return &workOrderService{
		repo:      repo,
		uow:       uow,
		inventory: inventory,
		pool:      pool,
		registry:  DefaultTaskRegistry(),
	}
}

func RunMountReservationExpiry(ctx context.Context, svc domain.MountService, logger *slog.Logger) {
	if svc == nil {
		return
	}
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if err := svc.Expire(ctx); err != nil && logger != nil {
				logger.WarnContext(ctx, "Expire work order reservations failed",
					"component", "work_order_expiry",
					"event", "work_order.reservation_expire_failed",
					"error_type", fmt.Sprintf("%T", err),
				)
			}
		}
	}
}

func (s *workOrderService) TaskTypes(_ context.Context) []domain.TaskTypeDescriptor {
	return s.registry.Descriptors()
}

func (s *workOrderService) Workflows(ctx context.Context) ([]domain.WorkflowTemplate, error) {
	return s.repo.WorkflowTemplates(ctx)
}

func (s *workOrderService) List(ctx context.Context, q domain.ManagedQuery, state, taskType string) ([]domain.MountOrder, int64, error) {
	return s.repo.List(ctx, q, state, taskType)
}

func (s *workOrderService) Detail(ctx context.Context, id uuid.UUID) (*domain.MountOrderDetail, error) {
	order, tasks, steps, actions, facts, err := s.repo.Detail(ctx, id)
	if err != nil {
		return nil, err
	}
	env, err := s.loadProjectionEnv(ctx, order.ID, tasks)
	if err != nil {
		return nil, err
	}
	reserved := isOrderReservedState(order.State)
	_, preview := EvaluateProjection(s.registry, order.State, tasks, env, buildFactMap(facts), reserved)
	order.Tasks = sortTasks(tasks)
	return &domain.MountOrderDetail{
		MountOrder:    *order,
		ApprovalSteps: steps,
		Actions:       actions,
		LatestFacts:   facts,
		Preview:       preview,
		DeviceContext: env.Devices,
	}, nil
}

func (s *workOrderService) Preview(ctx context.Context, id uuid.UUID) (domain.WorkOrderPreview, error) {
	order, tasks, err := s.repo.Order(ctx, id)
	if err != nil {
		return domain.WorkOrderPreview{}, err
	}
	facts, err := s.repo.LatestFacts(ctx, id)
	if err != nil {
		return domain.WorkOrderPreview{}, err
	}
	env, err := s.loadProjectionEnv(ctx, order.ID, tasks)
	if err != nil {
		return domain.WorkOrderPreview{}, err
	}
	_, preview := EvaluateProjection(s.registry, order.State, tasks, env, buildFactMap(facts), isOrderReservedState(order.State))
	return preview, nil
}

func (s *workOrderService) History(ctx context.Context, id uuid.UUID, q domain.ManagedQuery) ([]domain.MountAction, int64, error) {
	if _, _, err := s.repo.Order(ctx, id); err != nil {
		return nil, 0, err
	}
	return s.repo.History(ctx, id, q)
}

func (s *workOrderService) ExecutionFacts(ctx context.Context, id uuid.UUID, q domain.ManagedQuery) ([]domain.MountExecutionFact, int64, error) {
	if _, _, err := s.repo.Order(ctx, id); err != nil {
		return nil, 0, err
	}
	return s.repo.ExecutionFacts(ctx, id, q)
}

func (s *workOrderService) PositionHistory(ctx context.Context, deviceID uuid.UUID, q domain.ManagedQuery) ([]domain.MountPositionEvent, int64, error) {
	return s.repo.PositionHistory(ctx, deviceID, q)
}

func (s *workOrderService) IPHistory(ctx context.Context, deviceID uuid.UUID, q domain.ManagedQuery) ([]domain.MountDeviceIPEvent, int64, error) {
	return s.repo.IPHistory(ctx, deviceID, q)
}

func (s *workOrderService) Devices(ctx context.Context, q domain.ManagedQuery, taskType string) ([]domain.MountDeviceOption, int64, error) {
	return s.repo.Devices(ctx, q, taskType)
}

func (s *workOrderService) Racks(ctx context.Context, q domain.ManagedQuery) ([]domain.MountRackOption, int64, error) {
	return s.repo.Racks(ctx, q)
}

func (s *workOrderService) RackUnits(ctx context.Context, rackID uuid.UUID) ([]domain.RackUnitSlot, error) {
	return s.repo.RackUnits(ctx, rackID)
}

func (s *workOrderService) Subnets(ctx context.Context, q domain.ManagedQuery, zoneID *uuid.UUID, usage string) ([]domain.Subnet, int64, error) {
	return s.repo.Subnets(ctx, q, zoneID, usage)
}

func (s *workOrderService) WorkParts(ctx context.Context, q domain.ManagedQuery, deviceID *uuid.UUID) ([]domain.WorkPartOption, int64, error) {
	return s.repo.WorkParts(ctx, q, deviceID)
}

// =============================================================================
// Mutations
// =============================================================================

func (s *workOrderService) runTx(
	ctx context.Context,
	actor uuid.UUID,
	op, key string,
	input any,
	fn func(tx context.Context) (*domain.MountOrder, error),
) (*domain.MountOrder, error) {
	var out *domain.MountOrder
	err := s.uow.Write(ctx, func(tx context.Context) error {
		var innerErr error
		out, innerErr = managedReplay(tx, s.uow, actor, op, key, input, func() (*domain.MountOrder, error) {
			return fn(tx)
		})
		return innerErr
	})
	return out, err
}

func (s *workOrderService) Create(ctx context.Context, actor uuid.UUID, key string, cmd domain.WorkOrderCommand) (*domain.MountOrder, error) {
	return s.runTx(ctx, actor, "work_orders.create", key, cmd, func(ctx context.Context) (*domain.MountOrder, error) {
		title := strings.TrimSpace(cmd.Title)
		if title == "" || utf8.RuneCountInString(title) > 256 {
			return nil, workOrderParamError("工单标题不能为空且不超过 256 个字符")
		}
		if utf8.RuneCountInString(strings.TrimSpace(cmd.Notes)) > 1024 {
			return nil, workOrderParamError("工单备注不能超过 1024 个字符")
		}
		tmpl, err := s.resolveTemplate(ctx, cmd.WorkflowTemplateID)
		if err != nil {
			return nil, err
		}
		orderID := newServiceUUID()
		tasks, kind, requiresChange, err := s.buildTasks(orderID, cmd.Tasks, tmpl)
		if err != nil {
			return nil, err
		}
		if requiresChange && !cmd.CanChange {
			return nil, coreerrors.ErrPermissionDenied
		}
		env, err := s.loadProjectionEnv(ctx, orderID, tasks)
		if err != nil {
			return nil, err
		}
		proj, _ := EvaluateProjection(s.registry, domain.MountDraft, tasks, env, nil, false)
		if len(proj.InternalIssues) > 0 {
			return nil, issueConflictError(proj.InternalIssues)
		}

		now := time.Now().UTC()
		order := &domain.MountOrder{
			ID:                 orderID,
			Number:             assetNumber("WO"),
			OrderKind:          kind,
			Title:              title,
			Notes:              strings.TrimSpace(cmd.Notes),
			WorkflowTemplateID: tmpl.ID,
			WorkflowSnapshot:   datatypes.NewJSONType(*tmpl),
			State:              domain.MountDraft,
			CreatedBy:          actor,
			Version:            1,
			CreatedAt:          now,
			UpdatedAt:          now,
		}
		if err := s.repo.CreateOrder(ctx, order, tasks); err != nil {
			return nil, err
		}
		if err := s.repo.RecordAction(ctx, &domain.MountAction{
			OrderID: order.ID, ActionType: "create", ActorID: actor, ToState: domain.MountDraft, CreatedAt: now,
		}); err != nil {
			return nil, err
		}
		return order, nil
	})
}

func (s *workOrderService) Update(ctx context.Context, actor, id uuid.UUID, key string, cmd domain.WorkOrderCommand) (*domain.MountOrder, error) {
	return s.runTx(ctx, actor, "work_orders.update", key, map[string]any{"id": id, "cmd": cmd}, func(ctx context.Context) (*domain.MountOrder, error) {
		order, existingTasks, err := s.repo.Order(ctx, id)
		if err != nil {
			return nil, err
		}
		if order.State != domain.MountDraft {
			return nil, workOrderStateError("仅草稿状态可编辑")
		}
		if err := checkExpectedVersion(order.Version, cmd.ExpectedVersion); err != nil {
			return nil, err
		}
		title := strings.TrimSpace(cmd.Title)
		if title == "" || utf8.RuneCountInString(title) > 256 {
			return nil, workOrderParamError("工单标题不能为空且不超过 256 个字符")
		}
		tmpl := order.WorkflowSnapshot.Data()
		if cmd.WorkflowTemplateID != nil && *cmd.WorkflowTemplateID != order.WorkflowTemplateID {
			resolved, err := s.resolveTemplate(ctx, cmd.WorkflowTemplateID)
			if err != nil {
				return nil, err
			}
			tmpl = *resolved
		}
		_ = existingTasks
		tasks, kind, requiresChange, err := s.buildTasks(order.ID, cmd.Tasks, &tmpl)
		if err != nil {
			return nil, err
		}
		if requiresChange && !cmd.CanChange {
			return nil, coreerrors.ErrPermissionDenied
		}
		env, err := s.loadProjectionEnv(ctx, order.ID, tasks)
		if err != nil {
			return nil, err
		}
		proj, _ := EvaluateProjection(s.registry, domain.MountDraft, tasks, env, nil, false)
		if len(proj.InternalIssues) > 0 {
			return nil, issueConflictError(proj.InternalIssues)
		}

		order.OrderKind = kind
		order.Title = title
		order.Notes = strings.TrimSpace(cmd.Notes)
		order.WorkflowTemplateID = tmpl.ID
		order.WorkflowSnapshot = datatypes.NewJSONType(tmpl)
		if err := s.repo.UpdateDraft(ctx, order, cmd.ExpectedVersion, tasks); err != nil {
			return nil, err
		}
		if err := s.repo.RecordAction(ctx, &domain.MountAction{
			OrderID: order.ID, ActionType: "update", ActorID: actor, FromState: domain.MountDraft, ToState: domain.MountDraft, CreatedAt: time.Now().UTC(),
		}); err != nil {
			return nil, err
		}
		return order, nil
	})
}

func (s *workOrderService) Submit(ctx context.Context, actor, id uuid.UUID, key string, cmd domain.WorkOrderCommand) (*domain.MountOrder, error) {
	return s.runTx(ctx, actor, "work_orders.submit", key, map[string]any{"id": id, "cmd": cmd}, func(ctx context.Context) (*domain.MountOrder, error) {
		order, tasks, err := s.repo.Order(ctx, id)
		if err != nil {
			return nil, err
		}
		if order.State != domain.MountDraft {
			return nil, workOrderStateError("仅草稿状态可提交审批")
		}
		if err := checkExpectedVersion(order.Version, cmd.ExpectedVersion); err != nil {
			return nil, err
		}
		if s.requiresChange(tasks) && !cmd.CanChange {
			return nil, coreerrors.ErrPermissionDenied
		}
		env, err := s.loadProjectionEnv(ctx, order.ID, tasks)
		if err != nil {
			return nil, err
		}
		proj, _ := EvaluateProjection(s.registry, order.State, tasks, env, nil, false)
		if len(proj.InternalIssues) > 0 {
			return nil, issueConflictError(proj.InternalIssues)
		}
		now := time.Now().UTC()
		if err := s.repo.UpdateOrderState(ctx, order, order.Version, map[string]any{
			"state":        domain.MountSubmitted,
			"submitted_by": actor,
			"submitted_at": now,
		}); err != nil {
			return nil, err
		}
		snap := order.WorkflowSnapshot.Data()
		steps := make([]domain.WorkOrderApprovalStep, 0, max(1, len(snap.ApprovalSteps)))
		if len(snap.ApprovalSteps) == 0 {
			steps = append(steps, domain.WorkOrderApprovalStep{
				ID: newServiceUUID(), OrderID: order.ID, StepOrder: 1, StepName: "工单资源审批",
				Mode: "single", ApproverRoles: []string{}, State: "pending", CreatedAt: now,
			})
		} else {
			for _, st := range snap.ApprovalSteps {
				steps = append(steps, domain.WorkOrderApprovalStep{
					ID: newServiceUUID(), OrderID: order.ID, StepOrder: st.StepOrder, StepName: st.StepName,
					Mode: st.Mode, ApproverRoles: st.ApproverRoles, State: "pending", CreatedAt: now,
				})
			}
		}
		if err := s.repo.ReplaceApprovalSteps(ctx, order.ID, steps); err != nil {
			return nil, err
		}
		if err := s.repo.RecordAction(ctx, &domain.MountAction{
			OrderID: order.ID, ActionType: "submit", ActorID: actor, FromState: domain.MountDraft, ToState: domain.MountSubmitted, CreatedAt: now,
		}); err != nil {
			return nil, err
		}
		order.Tasks = tasks
		return order, nil
	})
}

func (s *workOrderService) Withdraw(ctx context.Context, actor, id uuid.UUID, key string, cmd domain.WorkOrderCommand) (*domain.MountOrder, error) {
	return s.runTx(ctx, actor, "work_orders.withdraw", key, map[string]any{"id": id, "cmd": cmd}, func(ctx context.Context) (*domain.MountOrder, error) {
		order, tasks, err := s.repo.Order(ctx, id)
		if err != nil {
			return nil, err
		}
		if order.State != domain.MountSubmitted {
			return nil, workOrderStateError("仅待审批状态可撤回")
		}
		if err := checkExpectedVersion(order.Version, cmd.ExpectedVersion); err != nil {
			return nil, err
		}
		now := time.Now().UTC()
		if err := s.repo.UpdateOrderState(ctx, order, order.Version, map[string]any{
			"state":        domain.MountDraft,
			"submitted_by": nil,
			"submitted_at": nil,
		}); err != nil {
			return nil, err
		}
		if err := s.repo.ReplaceApprovalSteps(ctx, order.ID, nil); err != nil {
			return nil, err
		}
		if err := s.repo.RecordAction(ctx, &domain.MountAction{
			OrderID: order.ID, ActionType: "withdraw", ActorID: actor, FromState: domain.MountSubmitted, ToState: domain.MountDraft, CreatedAt: now,
		}); err != nil {
			return nil, err
		}
		order.Tasks = tasks
		return order, nil
	})
}

func (s *workOrderService) Approve(ctx context.Context, actor, id uuid.UUID, key string, cmd domain.WorkOrderCommand) (*domain.MountOrder, error) {
	return s.runTx(ctx, actor, "work_orders.approve", key, map[string]any{"id": id, "cmd": cmd}, func(ctx context.Context) (*domain.MountOrder, error) {
		order, tasks, err := s.repo.Order(ctx, id)
		if err != nil {
			return nil, err
		}
		if order.SubmittedBy != nil && *order.SubmittedBy == actor {
			return nil, coreerrors.ErrPermissionDenied
		}
		if s.requiresChange(tasks) && !cmd.CanChange {
			return nil, coreerrors.ErrPermissionDenied
		}
		if order.State != domain.MountSubmitted {
			return nil, workOrderStateError("工单不在待审批状态")
		}
		if err := checkExpectedVersion(order.Version, cmd.ExpectedVersion); err != nil {
			return nil, err
		}
		if err := s.repo.LockTopology(ctx); err != nil {
			return nil, err
		}
		env, err := s.loadProjectionEnv(ctx, order.ID, tasks)
		if err != nil {
			return nil, err
		}
		proj, preview := EvaluateProjection(s.registry, order.State, tasks, env, nil, false)
		if !preview.Ready {
			return nil, issueConflictError(preview.Issues)
		}

		now := time.Now().UTC()
		action := &domain.MountAction{
			ID: newServiceUUID(), OrderID: order.ID, ActionType: "approve", ActorID: actor,
			FromState: domain.MountSubmitted, ToState: domain.MountApproved, Comment: strings.TrimSpace(cmd.Reason), CreatedAt: now,
		}
		if err := s.repo.RecordAction(ctx, action); err != nil {
			return nil, err
		}

		needsReservation := false
		for _, task := range sortTasks(tasks) {
			if task.State == domain.TaskCanceled {
				continue
			}
			h, ok := s.registry.Get(task.TaskType)
			if !ok {
				return nil, workOrderParamError("未知任务类型: " + task.TaskType)
			}
			if h.Descriptor().RequiresReservation {
				needsReservation = true
			}
			if err := h.Reserve(ctx, s.repo, env, order, task, action, proj, now); err != nil {
				return nil, err
			}
		}

		var expiresAt *time.Time
		if needsReservation {
			t := now.Add(defaultMountReservationTTL)
			expiresAt = &t
		}
		if err := s.repo.UpdateOrderState(ctx, order, order.Version, map[string]any{
			"state":                  domain.MountApproved,
			"approved_by":            actor,
			"approved_at":            now,
			"reservation_expires_at": expiresAt,
		}); err != nil {
			return nil, err
		}
		if err := s.markApprovalStep(ctx, order.ID, actor, "approved", strings.TrimSpace(cmd.Reason), now); err != nil {
			return nil, err
		}
		order.Tasks = tasks
		return order, nil
	})
}

func (s *workOrderService) Reject(ctx context.Context, actor, id uuid.UUID, key string, cmd domain.WorkOrderCommand) (*domain.MountOrder, error) {
	return s.runTx(ctx, actor, "work_orders.reject", key, map[string]any{"id": id, "cmd": cmd}, func(ctx context.Context) (*domain.MountOrder, error) {
		if strings.TrimSpace(cmd.Reason) == "" {
			return nil, workOrderParamError("驳回工单请填写原因")
		}
		order, tasks, err := s.repo.Order(ctx, id)
		if err != nil {
			return nil, err
		}
		if order.SubmittedBy != nil && *order.SubmittedBy == actor {
			return nil, coreerrors.ErrPermissionDenied
		}
		if order.State != domain.MountSubmitted {
			return nil, workOrderStateError("工单不在待审批状态")
		}
		if err := checkExpectedVersion(order.Version, cmd.ExpectedVersion); err != nil {
			return nil, err
		}
		now := time.Now().UTC()
		reason := strings.TrimSpace(cmd.Reason)
		if err := s.repo.UpdateOrderState(ctx, order, order.Version, map[string]any{
			"state":           domain.MountRejected,
			"rejected_by":     actor,
			"rejected_at":     now,
			"rejected_reason": reason,
		}); err != nil {
			return nil, err
		}
		if err := s.markApprovalStep(ctx, order.ID, actor, "rejected", reason, now); err != nil {
			return nil, err
		}
		if err := s.repo.RecordAction(ctx, &domain.MountAction{
			OrderID: order.ID, ActionType: "reject", ActorID: actor, FromState: domain.MountSubmitted, ToState: domain.MountRejected, Comment: reason, CreatedAt: now,
		}); err != nil {
			return nil, err
		}
		order.Tasks = tasks
		return order, nil
	})
}

func (s *workOrderService) Renew(ctx context.Context, actor, id uuid.UUID, key string, cmd domain.WorkOrderCommand) (*domain.MountOrder, error) {
	return s.runTx(ctx, actor, "work_orders.renew", key, map[string]any{"id": id, "cmd": cmd}, func(ctx context.Context) (*domain.MountOrder, error) {
		order, tasks, err := s.repo.Order(ctx, id)
		if err != nil {
			return nil, err
		}
		now := time.Now().UTC()
		if order.State != domain.MountApproved || order.ReservationExpiresAt == nil || !order.ReservationExpiresAt.After(now) {
			return nil, workOrderStateError("仅未到期且尚未执行的预占可以延期")
		}
		if err := checkExpectedVersion(order.Version, cmd.ExpectedVersion); err != nil {
			return nil, err
		}
		nextExpiry := now.Add(defaultMountReservationTTL)
		if err := s.repo.UpdateOrderState(ctx, order, order.Version, map[string]any{
			"reservation_expires_at": nextExpiry,
		}); err != nil {
			return nil, err
		}
		if err := s.repo.RecordAction(ctx, &domain.MountAction{
			OrderID: order.ID, ActionType: "renew", ActorID: actor, FromState: domain.MountApproved, ToState: domain.MountApproved, CreatedAt: now,
		}); err != nil {
			return nil, err
		}
		order.Tasks = tasks
		return order, nil
	})
}

func (s *workOrderService) Start(ctx context.Context, actor, id uuid.UUID, key string, cmd domain.WorkOrderCommand) (*domain.MountOrder, error) {
	return s.runTx(ctx, actor, "work_orders.start", key, map[string]any{"id": id, "cmd": cmd}, func(ctx context.Context) (*domain.MountOrder, error) {
		order, tasks, err := s.repo.Order(ctx, id)
		if err != nil {
			return nil, err
		}
		if order.ApprovedBy != nil && *order.ApprovedBy == actor {
			return nil, coreerrors.ErrPermissionDenied
		}
		if s.requiresChange(tasks) && !cmd.CanChange {
			return nil, coreerrors.ErrPermissionDenied
		}
		now := time.Now().UTC()
		if order.State != domain.MountApproved || (order.ReservationExpiresAt != nil && !order.ReservationExpiresAt.After(now)) {
			return nil, workOrderStateError("工单尚未批准或预占已到期")
		}
		if err := checkExpectedVersion(order.Version, cmd.ExpectedVersion); err != nil {
			return nil, err
		}
		if err := s.repo.LockTopology(ctx); err != nil {
			return nil, err
		}
		env, err := s.loadProjectionEnv(ctx, order.ID, tasks)
		if err != nil {
			return nil, err
		}
		_, preview := EvaluateProjection(s.registry, order.State, tasks, env, nil, true)
		if !preview.Ready {
			return nil, issueConflictError(preview.Issues)
		}
		if err := s.repo.UpdateOrderState(ctx, order, order.Version, map[string]any{
			"state":      domain.MountExecuting,
			"started_by": actor,
			"started_at": now,
		}); err != nil {
			return nil, err
		}
		if err := s.unlockEarliestWave(ctx, tasks); err != nil {
			return nil, err
		}
		if err := s.repo.RecordAction(ctx, &domain.MountAction{
			OrderID: order.ID, ActionType: "start", ActorID: actor, FromState: domain.MountApproved, ToState: domain.MountExecuting, CreatedAt: now,
		}); err != nil {
			return nil, err
		}
		_, updatedTasks, err := s.repo.Order(ctx, id)
		if err != nil {
			return nil, err
		}
		order.Tasks = updatedTasks
		return order, nil
	})
}

func (s *workOrderService) RecordExecution(ctx context.Context, actor, id uuid.UUID, key string, cmd domain.WorkOrderCommand) (*domain.MountOrder, error) {
	return s.runTx(ctx, actor, "work_orders.record", key, map[string]any{"id": id, "cmd": cmd}, func(ctx context.Context) (*domain.MountOrder, error) {
		if len(cmd.Facts) == 0 {
			return nil, workOrderParamError("请提供至少一条现场执行记录")
		}
		order, tasks, err := s.repo.Order(ctx, id)
		if err != nil {
			return nil, err
		}
		if order.State != domain.MountExecuting {
			return nil, workOrderStateError("工单尚未进入现场执行")
		}
		if err := checkExpectedVersion(order.Version, cmd.ExpectedVersion); err != nil {
			return nil, err
		}
		if s.requiresChange(tasks) && !cmd.CanChange {
			return nil, coreerrors.ErrPermissionDenied
		}

		taskByID := make(map[uuid.UUID]domain.WorkOrderTask, len(tasks))
		for _, t := range tasks {
			taskByID[t.ID] = t
		}
		existingFacts, err := s.repo.LatestFacts(ctx, id)
		if err != nil {
			return nil, err
		}
		latestMap := buildFactMap(existingFacts)

		now := time.Now().UTC()
		action := &domain.MountAction{
			ID: newServiceUUID(), OrderID: order.ID, ActionType: "record_execution", ActorID: actor,
			FromState: domain.MountExecuting, ToState: domain.MountExecuting, CreatedAt: now,
		}
		if err := s.repo.RecordAction(ctx, action); err != nil {
			return nil, err
		}

		touchedTasks := make(map[uuid.UUID]bool)
		for _, fIn := range cmd.Facts {
			task, ok := taskByID[fIn.TaskID]
			if !ok {
				return nil, workOrderParamError("执行结果关联的任务不存在于当前工单")
			}
			if task.State == domain.TaskCanceled {
				return nil, workOrderStateError("已撤销的任务不能再登记执行结果")
			}
			for _, other := range tasks {
				if other.State != domain.TaskCanceled && other.StageOrder < task.StageOrder && other.State != domain.TaskCompleted {
					return nil, workOrderStateError(fmt.Sprintf("波次门控：请先完成前置第 %d 波次任务「%s」", other.StageOrder, other.Title))
				}
			}
			h, ok := s.registry.Get(task.TaskType)
			if !ok {
				return nil, workOrderParamError("未知任务类型: " + task.TaskType)
			}
			fact, err := h.ValidateFact(ctx, s.repo, order, task, action.ID, fIn, actor, latestMap, now)
			if err != nil {
				return nil, err
			}
			if err := s.repo.UpsertLatestFact(ctx, &fact); err != nil {
				return nil, err
			}
			latestMap[factLookupKey(fact.TaskID, fact.SubjectKey)] = fact
			touchedTasks[task.ID] = true
		}

		for i := range tasks {
			t := &tasks[i]
			if !touchedTasks[t.ID] {
				continue
			}
			h, _ := s.registry.Get(t.TaskType)
			updates := map[string]any{}
			if t.StartedAt == nil {
				updates["started_at"] = now
				t.StartedAt = &now
			}
			if h.IsComplete(*t, latestMap) {
				t.State = domain.TaskCompleted
				t.CompletedAt = &now
				updates["state"] = domain.TaskCompleted
				updates["completed_at"] = now
			} else {
				t.State = domain.TaskExecuting
				updates["state"] = domain.TaskExecuting
				updates["completed_at"] = nil
			}
			if err := s.repo.UpdateTask(ctx, t.ID, updates); err != nil {
				return nil, err
			}
		}
		if err := s.unlockEarliestWave(ctx, tasks); err != nil {
			return nil, err
		}
		if err := s.repo.UpdateOrderState(ctx, order, order.Version, map[string]any{}); err != nil {
			return nil, err
		}
		_, updatedTasks, err := s.repo.Order(ctx, id)
		if err != nil {
			return nil, err
		}
		order.Tasks = updatedTasks
		return order, nil
	})
}

func (s *workOrderService) CancelTask(ctx context.Context, actor, id, taskID uuid.UUID, key string, cmd domain.WorkOrderCommand) (*domain.MountOrder, error) {
	return s.runTx(ctx, actor, "work_orders.cancel_task", key, map[string]any{"id": id, "task_id": taskID, "cmd": cmd}, func(ctx context.Context) (*domain.MountOrder, error) {
		reason := strings.TrimSpace(cmd.Reason)
		if reason == "" {
			return nil, workOrderParamError("撤销子任务请填写说明")
		}
		order, tasks, err := s.repo.Order(ctx, id)
		if err != nil {
			return nil, err
		}
		if order.State != domain.MountApproved && order.State != domain.MountExecuting {
			return nil, workOrderStateError("仅已批准或执行中的工单支持局部撤销子任务")
		}
		if err := checkExpectedVersion(order.Version, cmd.ExpectedVersion); err != nil {
			return nil, err
		}
		if err := s.repo.LockTopology(ctx); err != nil {
			return nil, err
		}
		facts, err := s.repo.LatestFacts(ctx, id)
		if err != nil {
			return nil, err
		}
		latestMap := buildFactMap(facts)
		env, err := s.loadProjectionEnv(ctx, order.ID, tasks)
		if err != nil {
			return nil, err
		}
		proj, _ := EvaluateProjection(s.registry, order.State, tasks, env, latestMap, true)
		cascadeIDs := ComputeCancelCascade(tasks, taskID, proj.TaskDevices)
		if len(cascadeIDs) == 0 {
			return nil, domain.ErrManagedNotFound
		}

		taskByID := make(map[uuid.UUID]domain.WorkOrderTask, len(tasks))
		for _, t := range tasks {
			taskByID[t.ID] = t
		}
		for _, cid := range cascadeIDs {
			ct := taskByID[cid]
			if h, ok := s.registry.Get(ct.TaskType); ok {
				if err := h.CheckCancelable(ct, latestMap); err != nil {
					return nil, err
				}
			}
		}

		now := time.Now().UTC()
		action := &domain.MountAction{
			ID: newServiceUUID(), OrderID: order.ID, TaskID: &taskID, ActionType: "cancel_task", ActorID: actor,
			FromState: order.State, ToState: order.State, Comment: reason, CreatedAt: now,
		}
		if err := s.repo.RecordAction(ctx, action); err != nil {
			return nil, err
		}

		canceledSet := make(map[uuid.UUID]bool, len(cascadeIDs))
		for i := len(cascadeIDs) - 1; i >= 0; i-- {
			cid := cascadeIDs[i]
			canceledSet[cid] = true
			ct := taskByID[cid]
			if h, ok := s.registry.Get(ct.TaskType); ok {
				if err := h.Release(ctx, s.repo, env, order, ct, action, now); err != nil {
					return nil, err
				}
			}
			if err := s.repo.MarkTaskCanceled(ctx, ct.ID, actor, reason, now); err != nil {
				return nil, err
			}
		}

		remaining := make([]domain.WorkOrderTask, 0, len(tasks))
		needsReservation := false
		for i := range tasks {
			if canceledSet[tasks[i].ID] {
				tasks[i].State = domain.TaskCanceled
				continue
			}
			if tasks[i].State != domain.TaskCanceled {
				remaining = append(remaining, tasks[i])
				if h, ok := s.registry.Get(tasks[i].TaskType); ok && h.Descriptor().RequiresReservation {
					needsReservation = true
				}
			}
		}

		fields := map[string]any{}
		if len(remaining) == 0 {
			fields["state"] = domain.MountCanceled
			fields["canceled_by"] = actor
			fields["canceled_at"] = now
			fields["cancel_reason"] = reason
			fields["reservation_expires_at"] = nil
		} else if !needsReservation {
			fields["reservation_expires_at"] = nil
		}
		if err := s.repo.UpdateOrderState(ctx, order, order.Version, fields); err != nil {
			return nil, err
		}
		if len(remaining) > 0 && order.State == domain.MountExecuting {
			if err := s.unlockEarliestWave(ctx, remaining); err != nil {
				return nil, err
			}
		}
		_, updatedTasks, err := s.repo.Order(ctx, id)
		if err != nil {
			return nil, err
		}
		order.Tasks = updatedTasks
		return order, nil
	})
}

func (s *workOrderService) SubmitAcceptance(ctx context.Context, actor, id uuid.UUID, key string, cmd domain.WorkOrderCommand) (*domain.MountOrder, error) {
	return s.runTx(ctx, actor, "work_orders.submit_acceptance", key, map[string]any{"id": id, "cmd": cmd}, func(ctx context.Context) (*domain.MountOrder, error) {
		order, tasks, err := s.repo.Order(ctx, id)
		if err != nil {
			return nil, err
		}
		if order.State != domain.MountExecuting {
			return nil, workOrderStateError("仅执行中工单可提交验收")
		}
		if err := checkExpectedVersion(order.Version, cmd.ExpectedVersion); err != nil {
			return nil, err
		}
		facts, err := s.repo.LatestFacts(ctx, id)
		if err != nil {
			return nil, err
		}
		latestMap := buildFactMap(facts)
		activeCount := 0
		for _, task := range tasks {
			if task.State == domain.TaskCanceled {
				continue
			}
			activeCount++
			h, ok := s.registry.Get(task.TaskType)
			if !ok || !h.IsComplete(task, latestMap) {
				return nil, workOrderStateError(fmt.Sprintf("任务「%s」尚未完成全部现场执行登记", task.Title))
			}
		}
		if activeCount == 0 {
			return nil, workOrderStateError("工单已无有效可执行任务")
		}
		now := time.Now().UTC()
		if err := s.repo.UpdateOrderState(ctx, order, order.Version, map[string]any{
			"state":                   domain.MountAcceptancePending,
			"acceptance_submitted_by": actor,
			"acceptance_submitted_at": now,
		}); err != nil {
			return nil, err
		}
		if err := s.repo.RecordAction(ctx, &domain.MountAction{
			OrderID: order.ID, ActionType: "submit_acceptance", ActorID: actor, FromState: domain.MountExecuting, ToState: domain.MountAcceptancePending, CreatedAt: now,
		}); err != nil {
			return nil, err
		}
		order.Tasks = tasks
		return order, nil
	})
}

func (s *workOrderService) ReturnExecution(ctx context.Context, actor, id uuid.UUID, key string, cmd domain.WorkOrderCommand) (*domain.MountOrder, error) {
	return s.runTx(ctx, actor, "work_orders.return", key, map[string]any{"id": id, "cmd": cmd}, func(ctx context.Context) (*domain.MountOrder, error) {
		reason := strings.TrimSpace(cmd.Reason)
		if reason == "" {
			return nil, workOrderParamError("退回工单执行请填写原因")
		}
		order, tasks, err := s.repo.Order(ctx, id)
		if err != nil {
			return nil, err
		}
		if order.State != domain.MountAcceptancePending {
			return nil, workOrderStateError("工单不在待验收状态")
		}
		if err := checkExpectedVersion(order.Version, cmd.ExpectedVersion); err != nil {
			return nil, err
		}
		now := time.Now().UTC()
		if err := s.repo.UpdateOrderState(ctx, order, order.Version, map[string]any{
			"state":           domain.MountExecuting,
			"returned_reason": reason,
		}); err != nil {
			return nil, err
		}
		if err := s.repo.RecordAction(ctx, &domain.MountAction{
			OrderID: order.ID, ActionType: "return", ActorID: actor, FromState: domain.MountAcceptancePending, ToState: domain.MountExecuting, Comment: reason, CreatedAt: now,
		}); err != nil {
			return nil, err
		}
		order.Tasks = tasks
		return order, nil
	})
}

func (s *workOrderService) Accept(ctx context.Context, actor, id uuid.UUID, key string, cmd domain.WorkOrderCommand) (*domain.MountOrder, error) {
	return s.runTx(ctx, actor, "work_orders.accept", key, map[string]any{"id": id, "cmd": cmd}, func(ctx context.Context) (*domain.MountOrder, error) {
		order, tasks, err := s.repo.Order(ctx, id)
		if err != nil {
			return nil, err
		}
		if order.State != domain.MountAcceptancePending {
			return nil, workOrderStateError("工单不在待验收状态")
		}
		if err := checkExpectedVersion(order.Version, cmd.ExpectedVersion); err != nil {
			return nil, err
		}
		if s.requiresChange(tasks) && !cmd.CanChange {
			return nil, coreerrors.ErrPermissionDenied
		}
		if err := s.repo.LockTopology(ctx); err != nil {
			return nil, err
		}
		facts, err := s.repo.LatestFacts(ctx, id)
		if err != nil {
			return nil, err
		}
		latestMap := buildFactMap(facts)
		env, err := s.loadProjectionEnv(ctx, order.ID, tasks)
		if err != nil {
			return nil, err
		}
		proj, preview := EvaluateProjection(s.registry, order.State, tasks, env, latestMap, true)
		if !preview.Ready {
			return nil, issueConflictError(preview.Issues)
		}

		now := time.Now().UTC()
		action := &domain.MountAction{
			ID: newServiceUUID(), OrderID: order.ID, ActionType: "accept", ActorID: actor,
			FromState: domain.MountAcceptancePending, ToState: domain.MountCompleted, Comment: strings.TrimSpace(cmd.Reason), CreatedAt: now,
		}
		if err := s.repo.RecordAction(ctx, action); err != nil {
			return nil, err
		}

		for _, task := range sortTasks(tasks) {
			if task.State == domain.TaskCanceled {
				continue
			}
			h, ok := s.registry.Get(task.TaskType)
			if !ok {
				return nil, workOrderParamError("未知任务类型: " + task.TaskType)
			}
			if !h.IsComplete(task, latestMap) {
				return nil, workOrderStateError(fmt.Sprintf("任务「%s」未完成全部现场执行", task.Title))
			}
			if err := h.Apply(ctx, s.repo, env, order, task, action, latestMap, proj, now); err != nil {
				return nil, err
			}
		}

		if err := s.repo.ReleaseAllOrderClaims(ctx, order.ID); err != nil {
			return nil, err
		}
		if err := s.repo.ReleaseOrderPartClaims(ctx, order.ID); err != nil {
			return nil, err
		}
		if err := s.repo.UpdateOrderState(ctx, order, order.Version, map[string]any{
			"state":                  domain.MountCompleted,
			"completed_by":           actor,
			"completed_at":           now,
			"reservation_expires_at": nil,
		}); err != nil {
			return nil, err
		}
		order.Tasks = tasks
		return order, nil
	})
}

func (s *workOrderService) Cancel(ctx context.Context, actor, id uuid.UUID, key string, cmd domain.WorkOrderCommand) (*domain.MountOrder, error) {
	return s.runTx(ctx, actor, "work_orders.cancel", key, map[string]any{"id": id, "cmd": cmd}, func(ctx context.Context) (*domain.MountOrder, error) {
		order, tasks, err := s.repo.Order(ctx, id)
		if err != nil {
			return nil, err
		}
		switch order.State {
		case domain.MountDraft, domain.MountSubmitted, domain.MountApproved, domain.MountExecuting:
		default:
			return nil, workOrderStateError("当前工单状态不可撤销")
		}
		if err := checkExpectedVersion(order.Version, cmd.ExpectedVersion); err != nil {
			return nil, err
		}
		reason := strings.TrimSpace(cmd.Reason)
		if order.State == domain.MountApproved || order.State == domain.MountExecuting {
			if reason == "" {
				return nil, workOrderParamError("撤销已批准或执行中的工单请填写原因")
			}
		}

		var env *ProjectionEnv
		if order.State == domain.MountApproved || order.State == domain.MountExecuting {
			if err := s.repo.LockTopology(ctx); err != nil {
				return nil, err
			}
			facts, err := s.repo.LatestFacts(ctx, id)
			if err != nil {
				return nil, err
			}
			latestMap := buildFactMap(facts)
			for _, task := range tasks {
				if task.State == domain.TaskCanceled {
					continue
				}
				if h, ok := s.registry.Get(task.TaskType); ok {
					if err := h.CheckCancelable(task, latestMap); err != nil {
						return nil, err
					}
				}
			}
			env, err = s.loadProjectionEnv(ctx, order.ID, tasks)
			if err != nil {
				return nil, err
			}
		}

		now := time.Now().UTC()
		action := &domain.MountAction{
			ID: newServiceUUID(), OrderID: order.ID, ActionType: "cancel", ActorID: actor,
			FromState: order.State, ToState: domain.MountCanceled, Comment: reason, CreatedAt: now,
		}
		if err := s.repo.RecordAction(ctx, action); err != nil {
			return nil, err
		}

		if env != nil {
			sorted := sortTasks(tasks)
			for i := len(sorted) - 1; i >= 0; i-- {
				task := sorted[i]
				if task.State == domain.TaskCanceled {
					continue
				}
				if h, ok := s.registry.Get(task.TaskType); ok {
					if err := h.Release(ctx, s.repo, env, order, task, action, now); err != nil {
						return nil, err
					}
				}
			}
			if _, err := s.repo.ReleaseOrderIPAllocations(ctx, order.ID); err != nil {
				return nil, err
			}
			if err := s.repo.ReleaseOrderRackUnits(ctx, order.ID); err != nil {
				return nil, err
			}
			if err := s.repo.ReleaseOrderPartClaims(ctx, order.ID); err != nil {
				return nil, err
			}
			if err := s.repo.ReleaseAllOrderClaims(ctx, order.ID); err != nil {
				return nil, err
			}
		}
		for _, task := range tasks {
			if task.State != domain.TaskCanceled {
				if err := s.repo.MarkTaskCanceled(ctx, task.ID, actor, reason, now); err != nil {
					return nil, err
				}
			}
		}
		if err := s.repo.UpdateOrderState(ctx, order, order.Version, map[string]any{
			"state":                  domain.MountCanceled,
			"canceled_by":            actor,
			"canceled_at":            now,
			"cancel_reason":          reason,
			"reservation_expires_at": nil,
		}); err != nil {
			return nil, err
		}
		_, updatedTasks, err := s.repo.Order(ctx, id)
		if err != nil {
			return nil, err
		}
		order.Tasks = updatedTasks
		return order, nil
	})
}

func (s *workOrderService) Expire(ctx context.Context) error {
	now := time.Now().UTC()
	ids, err := s.repo.ExpiredApprovedOrders(ctx, now, 20)
	if err != nil {
		return err
	}
	for _, id := range ids {
		if err := s.uow.Write(ctx, func(txCtx context.Context) error {
			if err := s.repo.LockTopology(txCtx); err != nil {
				return err
			}
			order, tasks, err := s.repo.Order(txCtx, id)
			if err != nil {
				if errors.Is(err, domain.ErrManagedNotFound) {
					return nil
				}
				return err
			}
			if order.State != domain.MountApproved || order.ReservationExpiresAt == nil || order.ReservationExpiresAt.After(now) {
				return nil
			}
			env, err := s.loadProjectionEnv(txCtx, order.ID, tasks)
			if err != nil {
				return err
			}
			action := &domain.MountAction{
				ID: newServiceUUID(), OrderID: order.ID, ActionType: "expire", ActorID: order.CreatedBy,
				FromState: domain.MountApproved, ToState: domain.MountDraft, Comment: "预占到期自动释放退回草稿", CreatedAt: now,
			}
			if err := s.repo.RecordAction(txCtx, action); err != nil {
				return err
			}
			sorted := sortTasks(tasks)
			for i := len(sorted) - 1; i >= 0; i-- {
				if sorted[i].State == domain.TaskCanceled {
					continue
				}
				if h, ok := s.registry.Get(sorted[i].TaskType); ok {
					if err := h.Release(txCtx, s.repo, env, order, sorted[i], action, now); err != nil {
						return err
					}
				}
				if err := s.repo.UpdateTask(txCtx, sorted[i].ID, map[string]any{"state": domain.TaskPending}); err != nil {
					return err
				}
			}
			if _, err := s.repo.ReleaseOrderIPAllocations(txCtx, order.ID); err != nil {
				return err
			}
			if err := s.repo.ReleaseOrderRackUnits(txCtx, order.ID); err != nil {
				return err
			}
			if err := s.repo.ReleaseOrderPartClaims(txCtx, order.ID); err != nil {
				return err
			}
			if err := s.repo.ReleaseAllOrderClaims(txCtx, order.ID); err != nil {
				return err
			}
			if err := s.repo.ReplaceApprovalSteps(txCtx, order.ID, nil); err != nil {
				return err
			}
			return s.repo.UpdateOrderState(txCtx, order, order.Version, map[string]any{
				"state":                  domain.MountDraft,
				"reservation_expires_at": nil,
				"submitted_by":           nil,
				"submitted_at":           nil,
				"approved_by":            nil,
				"approved_at":            nil,
			})
		}); err != nil {
			return err
		}
	}
	return nil
}

// =============================================================================
// Engine Internal Helpers
// =============================================================================

func (s *workOrderService) resolveTemplate(ctx context.Context, templateID *uuid.UUID) (*domain.WorkflowTemplate, error) {
	id := domain.DefaultWorkflowTemplateID
	if templateID != nil && *templateID != uuid.Nil {
		id = *templateID
	}
	tmpl, err := s.repo.WorkflowTemplate(ctx, id)
	if err != nil {
		return nil, workOrderParamError("所选流程模板不存在")
	}
	if !tmpl.IsEnabled {
		return nil, workOrderStateError("所选流程模板已停用")
	}
	return tmpl, nil
}

func (s *workOrderService) buildTasks(orderID uuid.UUID, inputs []domain.WorkOrderTaskInput, tmpl *domain.WorkflowTemplate) ([]domain.WorkOrderTask, string, bool, error) {
	if len(inputs) == 0 || len(inputs) > 64 {
		return nil, "", false, workOrderParamError("工单至少须包含 1 个且不超过 64 个子任务")
	}
	allowed := make(map[string]bool, len(tmpl.TaskTypes))
	for _, tt := range tmpl.TaskTypes {
		allowed[tt] = true
	}
	now := time.Now().UTC()
	tasks := make([]domain.WorkOrderTask, 0, len(inputs))
	typesSeen := make(map[string]bool)
	seqByStage := make(map[int]int)
	requiresChange := false

	for idx, in := range inputs {
		h, ok := s.registry.Get(in.TaskType)
		if !ok {
			return nil, "", false, workOrderParamError("未注册的任务类型: " + in.TaskType)
		}
		if len(allowed) > 0 && !allowed[in.TaskType] {
			return nil, "", false, workOrderParamError("流程模板不支持任务类型: " + in.TaskType)
		}
		if h.RequiresChangePermission() {
			requiresChange = true
		}
		normalized, _, _, err := h.NormalizeInput(in.Payload)
		if err != nil {
			return nil, "", false, err
		}
		stage := in.StageOrder
		if stage <= 0 {
			stage = h.Descriptor().DefaultStageOrder
		}
		if stage <= 0 {
			stage = 1
		}
		seqByStage[stage]++
		seq := in.Sequence
		if seq <= 0 {
			seq = seqByStage[stage]
		}
		title := strings.TrimSpace(in.Title)
		if title == "" {
			title = fmt.Sprintf("%s #%d", h.Descriptor().Name, idx+1)
		}
		tid := newServiceUUID()
		if in.ID != nil && *in.ID != uuid.Nil {
			tid = *in.ID
		}
		typesSeen[in.TaskType] = true
		tasks = append(tasks, domain.WorkOrderTask{
			ID:         tid,
			OrderID:    orderID,
			TaskType:   in.TaskType,
			StageOrder: stage,
			Sequence:   seq,
			Title:      title,
			Payload:    normalized,
			State:      domain.TaskPending,
			CreatedAt:  now,
			UpdatedAt:  now,
		})
	}
	kind := domain.OrderKindMultiTask
	if len(typesSeen) == 1 {
		for k := range typesSeen {
			kind = k
		}
	}
	return sortTasks(tasks), kind, requiresChange, nil
}

func (s *workOrderService) requiresChange(tasks []domain.WorkOrderTask) bool {
	for _, t := range tasks {
		if t.State == domain.TaskCanceled {
			continue
		}
		if h, ok := s.registry.Get(t.TaskType); ok && h.RequiresChangePermission() {
			return true
		}
	}
	return false
}

func (s *workOrderService) unlockEarliestWave(ctx context.Context, tasks []domain.WorkOrderTask) error {
	minWave := 0
	for _, t := range tasks {
		if t.State != domain.TaskCanceled && t.State != domain.TaskCompleted {
			if minWave == 0 || t.StageOrder < minWave {
				minWave = t.StageOrder
			}
		}
	}
	if minWave == 0 {
		return nil
	}
	for _, t := range tasks {
		if t.StageOrder == minWave && t.State == domain.TaskPending {
			if err := s.repo.UpdateTask(ctx, t.ID, map[string]any{"state": domain.TaskReady}); err != nil {
				return err
			}
		}
	}
	return nil
}

func (s *workOrderService) markApprovalStep(ctx context.Context, orderID, actor uuid.UUID, state, comment string, at time.Time) error {
	steps := []domain.WorkOrderApprovalStep{}
	if _, _, existingSteps, _, _, err := s.repo.Detail(ctx, orderID); err == nil && len(existingSteps) > 0 {
		for i := range existingSteps {
			existingSteps[i].State = state
			existingSteps[i].ActedBy = &actor
			existingSteps[i].ActedAt = &at
			existingSteps[i].Comment = comment
		}
		return s.repo.ReplaceApprovalSteps(ctx, orderID, existingSteps)
	}
	_ = steps
	return nil
}

func (s *workOrderService) loadProjectionEnv(ctx context.Context, orderID uuid.UUID, tasks []domain.WorkOrderTask) (*ProjectionEnv, error) {
	env := &ProjectionEnv{
		OrderID:             orderID,
		OwnedIPTaskByAddrID: make(map[uuid.UUID]uuid.UUID),
		InstalledPartSlots:  make(map[uuid.UUID]map[uuid.UUID]string),
		CompatibleParts:     make(map[CompatPairKey]bool),
		DeviceRevisionIDs:   make(map[uuid.UUID]uuid.UUID),
		ValidLocations:      make(map[LocationCheckKey]string),
	}
	var deviceIDs, rackIDs, subnetIDs, partIDs []uuid.UUID
	var plannedPlans []domain.MountAddressPlan
	var destLocations []*domain.AssetLocation
	type cfgCheckPair struct {
		devID  uuid.UUID
		partID uuid.UUID
	}
	var cfgPairs []cfgCheckPair

	for _, t := range tasks {
		if t.State == domain.TaskCanceled {
			continue
		}
		switch t.TaskType {
		case domain.TaskDeviceMount:
			p, _, err := marshalTaskPayload[domain.MountTaskPayload](t.Payload)
			if err == nil {
				for _, item := range p.Items {
					deviceIDs = append(deviceIDs, item.DeviceID)
					rackIDs = append(rackIDs, item.RackID)
					for _, ip := range item.Addresses {
						subnetIDs = append(subnetIDs, ip.SubnetID)
						plannedPlans = append(plannedPlans, ip)
					}
				}
			}
		case domain.TaskDeviceRelocate:
			p, _, err := marshalTaskPayload[domain.RelocateTaskPayload](t.Payload)
			if err == nil {
				for _, item := range p.Items {
					deviceIDs = append(deviceIDs, item.DeviceID)
					rackIDs = append(rackIDs, item.RackID)
				}
			}
		case domain.TaskDeviceManagementIP:
			p, _, err := marshalTaskPayload[domain.ManagementIPTaskPayload](t.Payload)
			if err == nil {
				for _, item := range p.Items {
					deviceIDs = append(deviceIDs, item.DeviceID)
					for _, ip := range item.Addresses {
						subnetIDs = append(subnetIDs, ip.SubnetID)
						plannedPlans = append(plannedPlans, ip)
					}
				}
			}
		case domain.TaskDeviceConfiguration:
			p, _, err := marshalTaskPayload[domain.ConfigurationTaskPayload](t.Payload)
			if err == nil {
				if p.Destination != nil {
					destLocations = append(destLocations, p.Destination)
				}
				for _, item := range p.Items {
					deviceIDs = append(deviceIDs, item.DeviceID)
					for _, ch := range item.Parts {
						partIDs = append(partIDs, ch.PartID)
						if ch.Operation == "install" {
							cfgPairs = append(cfgPairs, cfgCheckPair{devID: item.DeviceID, partID: ch.PartID})
						}
					}
				}
			}
		case domain.TaskDeviceWarranty:
			p, _, err := marshalTaskPayload[domain.WarrantyTaskPayload](t.Payload)
			if err == nil {
				for _, item := range p.Items {
					deviceIDs = append(deviceIDs, item.DeviceID)
				}
			}
		case domain.TaskDeviceOffboard:
			p, _, err := marshalTaskPayload[domain.OffboardTaskPayload](t.Payload)
			if err == nil {
				if p.Destination != nil {
					destLocations = append(destLocations, p.Destination)
				}
				for _, item := range p.Items {
					deviceIDs = append(deviceIDs, item.DeviceID)
				}
			}
		}
	}

	deviceIDs = deduplicateUUIDs(deviceIDs)
	var err error
	env.Devices, err = s.repo.DeviceProfiles(ctx, deviceIDs)
	if err != nil {
		return nil, err
	}
	env.DeviceClaims, err = s.repo.DeviceClaimsByDevices(ctx, deviceIDs)
	if err != nil {
		return nil, err
	}
	specs, err := s.repo.DeviceSpecSummaries(ctx, deviceIDs)
	if err != nil {
		return nil, err
	}
	for id, dev := range specs {
		env.DeviceRevisionIDs[id] = dev.DeviceModelRevisionID
	}

	// Include current racks & current subnets of loaded devices.
	for _, dev := range env.Devices {
		if dev.RackID != nil {
			rackIDs = append(rackIDs, *dev.RackID)
		}
		for _, ip := range dev.AllocatedIPs {
			subnetIDs = append(subnetIDs, ip.SubnetID)
			if ip.OrderID == orderID {
				env.OwnedIPTaskByAddrID[ip.AddressID] = ip.TaskID
			}
		}
	}
	rackIDs = deduplicateUUIDs(rackIDs)
	env.Racks, err = s.repo.RackInfos(ctx, rackIDs)
	if err != nil {
		return nil, err
	}
	env.RackAllocations, err = s.repo.RackUnitAllocationsByRack(ctx, rackIDs)
	if err != nil {
		return nil, err
	}

	subnetIDs = deduplicateUUIDs(subnetIDs)
	env.Subnets, err = s.repo.SubnetsByIDs(ctx, subnetIDs)
	if err != nil {
		return nil, err
	}

	scopePairs := make([]domain.ScopeAddressKey, 0, len(plannedPlans))
	for _, plan := range plannedPlans {
		subnet, ok := env.Subnets[plan.SubnetID]
		if !ok {
			continue
		}
		if num, err := poolNumber(&subnet, plan.Address); err == nil {
			scopePairs = append(scopePairs, domain.ScopeAddressKey{ScopeID: subnet.NetworkScopeID, IPInteger: num})
		}
	}
	env.AddressesByIP, err = s.repo.AddressesByIP(ctx, scopePairs)
	if err != nil {
		return nil, err
	}
	addrIDs := make([]uuid.UUID, 0, len(env.AddressesByIP))
	for _, a := range env.AddressesByIP {
		addrIDs = append(addrIDs, a.ID)
	}
	if orderID != uuid.Nil {
		orderAllocs, err := s.repo.OrderIPAllocations(ctx, orderID)
		if err != nil {
			return nil, err
		}
		for _, a := range orderAllocs {
			env.OwnedIPTaskByAddrID[a.AddressID] = a.TaskID
		}
	}
	env.ConflictedAddrIDs, err = s.repo.ConflictedAddressIDs(ctx, addrIDs)
	if err != nil {
		return nil, err
	}

	partIDs = deduplicateUUIDs(partIDs)
	env.Parts, err = s.repo.PartsByIDs(ctx, partIDs)
	if err != nil {
		return nil, err
	}
	env.PartClaims, err = s.repo.PartClaimsByParts(ctx, partIDs)
	if err != nil {
		return nil, err
	}

	r := s.repo.AssetRecords(ctx)
	for _, devID := range deviceIDs {
		q := assetQ("device_id", devID)
		q.Filters = append(q.Filters, domain.AssetFilter{Field: "ended_recorded_at"})
		installed, err := r.PartAllocations.List(ctx, q)
		if err != nil {
			return nil, err
		}
		slots := make(map[uuid.UUID]string, len(installed.Items))
		for _, alloc := range installed.Items {
			if alloc.SlotKey != nil {
				slots[alloc.PartItemID] = *alloc.SlotKey
			} else {
				slots[alloc.PartItemID] = ""
			}
		}
		env.InstalledPartSlots[devID] = slots
	}
	for _, pair := range cfgPairs {
		devRev := env.DeviceRevisionIDs[pair.devID]
		part, ok := env.Parts[pair.partID]
		if !ok || devRev == uuid.Nil {
			continue
		}
		ck := CompatPairKey{DeviceRevisionID: devRev, PartRevisionID: part.PartModelRevisionID}
		if _, seen := env.CompatibleParts[ck]; !seen {
			err := componentCompatible(ctx, r, devRev, part.PartModelRevisionID)
			env.CompatibleParts[ck] = err == nil
		}
	}
	for _, loc := range destLocations {
		lk := locationKey(loc)
		if _, checked := env.ValidLocations[lk]; !checked {
			if err := validateWorkDestination(ctx, r, loc); err != nil {
				env.ValidLocations[lk] = err.Error()
			} else {
				env.ValidLocations[lk] = ""
			}
		}
	}
	return env, nil
}

func isOrderReservedState(state string) bool {
	return state == domain.MountApproved || state == domain.MountExecuting || state == domain.MountAcceptancePending
}

func checkExpectedVersion(actual, expected int64) error {
	if expected > 0 && expected != actual {
		return domain.ErrEditRevisionConflict
	}
	return nil
}

func issueConflictError(issues []domain.MountIssue) error {
	msg := "工单计划校验未通过"
	if len(issues) > 0 && issues[0].Message != "" {
		msg = issues[0].Message
	}
	return coreerrors.NewDomainError(409, response.CodeResourceConflict, msg).WithData(issues)
}

func newServiceUUID() uuid.UUID {
	if id, err := uuid.NewV7(); err == nil {
		return id
	}
	return uuid.New()
}
