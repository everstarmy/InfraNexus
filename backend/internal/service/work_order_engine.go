package service

import (
	"context"
	json "encoding/json/v2"
	"errors"
	"fmt"
	"log/slog"
	"slices"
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
	notifs    domain.NotificationService
	registry  *TaskRegistry
}

func NewMountService(
	repo domain.MountRepository,
	uow domain.ManagedUnitOfWork,
	inventory domain.LocationInventoryRepository,
	pool domain.AddressPoolRepository,
	notifs ...domain.NotificationService,
) domain.MountService {
	var notifSvc domain.NotificationService
	if len(notifs) > 0 {
		notifSvc = notifs[0]
	}
	return &workOrderService{
		repo:      repo,
		uow:       uow,
		inventory: inventory,
		pool:      pool,
		notifs:    notifSvc,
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

func (s *workOrderService) List(ctx context.Context, q domain.ManagedQuery, filter domain.WorkOrderListFilter) ([]domain.MountOrder, int64, error) {
	return s.repo.List(ctx, q, filter)
}

func (s *workOrderService) Executors(ctx context.Context, q domain.ManagedQuery, roleCodes []string) ([]domain.WorkOrderExecutorOption, int64, error) {
	return s.repo.EligibleExecutors(ctx, q, deduplicateStrings(roleCodes))
}

func (s *workOrderService) ensureCanViewOrder(ctx context.Context, orderID uuid.UUID, viewer domain.WorkOrderViewer) error {
	if viewer.ActorID == uuid.Nil || viewer.IsAdmin {
		return nil
	}
	allowed, err := s.repo.CanViewOrder(ctx, orderID, viewer)
	if err != nil {
		return err
	}
	if !allowed {
		return coreerrors.ErrPermissionDenied.WithMessage("无权查看未参与且无需您处理的工单")
	}
	return nil
}

func computeRecommendedView(order *domain.MountOrder, viewer domain.WorkOrderViewer) string {
	if order == nil {
		return "overview"
	}
	switch order.State {
	case domain.MountSubmitted:
		return "approver"
	case domain.MountApproved, domain.MountExecuting:
		return "executor"
	case domain.MountDraft, domain.MountRejected:
		return "creator"
	default:
		if viewer.CanAccept && order.State == domain.MountAcceptancePending {
			return "overview"
		}
		return "overview"
	}
}

func collectTaskLocations(tasks []domain.WorkOrderTask) ([]uuid.UUID, []uuid.UUID) {
	var whIDs, binIDs []uuid.UUID
	for _, t := range tasks {
		if t.State == domain.TaskCanceled {
			continue
		}
		switch t.TaskType {
		case domain.TaskDeviceConfiguration:
			if p, _, err := marshalTaskPayload[domain.ConfigurationTaskPayload](t.Payload); err == nil && p.Destination != nil {
				if p.Destination.WarehouseID != uuid.Nil {
					whIDs = append(whIDs, p.Destination.WarehouseID)
				}
				if p.Destination.BinID != nil && *p.Destination.BinID != uuid.Nil {
					binIDs = append(binIDs, *p.Destination.BinID)
				}
			}
		case domain.TaskDeviceOffboard:
			if p, _, err := marshalTaskPayload[domain.OffboardTaskPayload](t.Payload); err == nil && p.Destination != nil {
				if p.Destination.WarehouseID != uuid.Nil {
					whIDs = append(whIDs, p.Destination.WarehouseID)
				}
				if p.Destination.BinID != nil && *p.Destination.BinID != uuid.Nil {
					binIDs = append(binIDs, *p.Destination.BinID)
				}
			}
		}
	}
	return deduplicateUUIDs(whIDs), deduplicateUUIDs(binIDs)
}

func collectTaskReleaseAddressIDs(tasks []domain.WorkOrderTask) []uuid.UUID {
	var ids []uuid.UUID
	for _, t := range tasks {
		if t.State == domain.TaskCanceled || t.TaskType != domain.TaskDeviceManagementIP {
			continue
		}
		if p, _, err := marshalTaskPayload[domain.ManagementIPTaskPayload](t.Payload); err == nil {
			for _, it := range p.Items {
				ids = append(ids, it.ReleaseAddressIDs...)
			}
		}
	}
	return deduplicateUUIDs(ids)
}

func (s *workOrderService) Detail(ctx context.Context, id uuid.UUID, viewer domain.WorkOrderViewer) (*domain.MountOrderDetail, error) {
	order, tasks, steps, actions, facts, err := s.repo.Detail(ctx, id)
	if err != nil {
		return nil, err
	}
	if err := s.ensureCanViewOrder(ctx, id, viewer); err != nil {
		return nil, err
	}
	env, err := s.loadProjectionEnv(ctx, order.ID, tasks)
	if err != nil {
		return nil, err
	}
	var userIDs []uuid.UUID
	userIDs = append(userIDs, order.CreatedBy)
	if order.SubmittedBy != nil {
		userIDs = append(userIDs, *order.SubmittedBy)
	}
	if order.ApprovedBy != nil {
		userIDs = append(userIDs, *order.ApprovedBy)
	}
	if order.StartedBy != nil {
		userIDs = append(userIDs, *order.StartedBy)
	}
	if order.AcceptanceSubmittedBy != nil {
		userIDs = append(userIDs, *order.AcceptanceSubmittedBy)
	}
	if order.CompletedBy != nil {
		userIDs = append(userIDs, *order.CompletedBy)
	}
	names, err := s.repo.UserDisplayNames(ctx, deduplicateUUIDs(userIDs))
	if err != nil {
		return nil, err
	}
	whIDs, binIDs := collectTaskLocations(tasks)
	whContext, binContext, err := s.repo.LocationNames(ctx, whIDs, binIDs)
	if err != nil {
		return nil, err
	}
	var addrContext map[uuid.UUID]string
	if relAddrIDs := collectTaskReleaseAddressIDs(tasks); len(relAddrIDs) > 0 {
		addrs, err := s.repo.AddressesByIDs(ctx, relAddrIDs)
		if err != nil {
			return nil, err
		}
		if len(addrs) > 0 {
			addrContext = make(map[uuid.UUID]string, len(addrs))
			for aid, addr := range addrs {
				addrContext[aid] = numberAddress(addr.IPInteger)
			}
		}
	}
	reserved := isOrderReserved(order)
	_, preview := EvaluateProjection(s.registry, order.State, tasks, env, buildFactMap(facts), reserved)
	order.Tasks = sortTasks(tasks)
	detail := &domain.MountOrderDetail{
		MountOrder:       *order,
		CreatorName:      names[order.CreatedBy],
		RecommendedView:  computeRecommendedView(order, viewer),
		ApprovalSteps:    steps,
		Actions:          actions,
		LatestFacts:      facts,
		Preview:          preview,
		DeviceContext:    env.Devices,
		RackContext:      env.Racks,
		SubnetContext:    env.Subnets,
		PartContext:      env.Parts,
		AddressContext:   addrContext,
		WarehouseContext: whContext,
		BinContext:       binContext,
	}
	if order.SubmittedBy != nil {
		detail.SubmittedByName = names[*order.SubmittedBy]
	}
	if order.ApprovedBy != nil {
		detail.ApprovedByName = names[*order.ApprovedBy]
	}
	if order.StartedBy != nil {
		detail.StartedByName = names[*order.StartedBy]
	}
	if order.AcceptanceSubmittedBy != nil {
		detail.AcceptanceSubmittedByName = names[*order.AcceptanceSubmittedBy]
	}
	if order.CompletedBy != nil {
		for _, task := range tasks {
			if task.TaskType == domain.TaskCabling {
				detail.CablePaths, err = s.repo.AssetRecords(ctx).Cabling.Snapshots(ctx, id)
				if err != nil {
					return nil, err
				}
				break
			}
		}
		detail.CompletedByName = names[*order.CompletedBy]
	}
	return detail, nil
}

func (s *workOrderService) Preview(ctx context.Context, id uuid.UUID, viewer domain.WorkOrderViewer) (domain.WorkOrderPreview, error) {
	order, tasks, err := s.repo.Order(ctx, id)
	if err != nil {
		return domain.WorkOrderPreview{}, err
	}
	if err := s.ensureCanViewOrder(ctx, id, viewer); err != nil {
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
	_, preview := EvaluateProjection(s.registry, order.State, tasks, env, buildFactMap(facts), isOrderReserved(order))
	return preview, nil
}

func (s *workOrderService) History(ctx context.Context, id uuid.UUID, q domain.ManagedQuery, viewer domain.WorkOrderViewer) ([]domain.MountAction, int64, error) {
	if _, _, err := s.repo.Order(ctx, id); err != nil {
		return nil, 0, err
	}
	if err := s.ensureCanViewOrder(ctx, id, viewer); err != nil {
		return nil, 0, err
	}
	return s.repo.History(ctx, id, q)
}

func (s *workOrderService) ExecutionFacts(ctx context.Context, id uuid.UUID, q domain.ManagedQuery, viewer domain.WorkOrderViewer) ([]domain.MountExecutionFact, int64, error) {
	if _, _, err := s.repo.Order(ctx, id); err != nil {
		return nil, 0, err
	}
	if err := s.ensureCanViewOrder(ctx, id, viewer); err != nil {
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

func (s *workOrderService) Devices(ctx context.Context, q domain.ManagedQuery, filter domain.WorkDeviceFilter) ([]domain.MountDeviceOption, int64, error) {
	return s.repo.Devices(ctx, q, filter)
}

func (s *workOrderService) Racks(ctx context.Context, q domain.ManagedQuery, filter domain.WorkRackFilter) ([]domain.MountRackOption, int64, error) {
	return s.repo.Racks(ctx, q, filter)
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

func (s *workOrderService) WorkPartCatalog(ctx context.Context, deviceID uuid.UUID) (*domain.WorkPartCatalog, error) {
	catalog, err := s.repo.WorkPartCatalog(ctx, deviceID)
	if err != nil {
		return nil, err
	}
	catalog.Coverage = coverageOn(catalog.Warranty, time.Now().In(time.FixedZone("CST", 8*3600)).Format(time.DateOnly))
	return catalog, nil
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
		var take *domain.Stocktake
		if cmd.StocktakeID != nil {
			if !cmd.CanReviewStock || !cmd.CanPlan {
				return nil, coreerrors.ErrPermissionDenied
			}
			var err error
			take, err = s.repo.AssetRecords(ctx).Counts.Get(ctx, *cmd.StocktakeID, true)
			if err != nil {
				return nil, err
			}
			if take.State != "reviewed" || len(take.Review.Data().Differences) == 0 || take.OrderID != nil {
				return nil, workOrderStateError("该盘点无可生成工单的已复核差异")
			}
			cmd.Title = "硬盘盘点差异纠正 · " + take.Number
			cmd.Notes = "按盘点单 " + take.Number + " 的已复核差异逐项核实，并登记纠正凭证。"
			cmd.Tasks = stocktakeCorrectionTasks(take, cmd.Notes)
		}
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
		now := time.Now().UTC()
		orderID := newServiceUUID()
		tasks, kind, requiresChange, err := s.buildTasks(ctx, orderID, actor, cmd.Tasks, tmpl, now, take != nil, nil)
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

		order := &domain.MountOrder{
			ID:                 orderID,
			Number:             assetNumber("WO"),
			StocktakeID:        cmd.StocktakeID,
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
		if err := s.checkRenewalConflicts(ctx, orderID, tasks); err != nil {
			return nil, err
		}
		if err := s.repo.CreateOrder(ctx, order, tasks); err != nil {
			return nil, err
		}
		if take != nil {
			take.OrderID = &order.ID
			take.Version++
			if err := s.repo.AssetRecords(ctx).Counts.Save(ctx, take); err != nil {
				return nil, err
			}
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
		if order.StocktakeID != nil {
			// Preserve server-issued checklist bindings, including historical manual sheets.
			if len(cmd.Tasks) != len(existingTasks) {
				return nil, workOrderParamError("盘点纠正任务不可增删")
			}
			byID := make(map[uuid.UUID]domain.WorkOrderTask, len(existingTasks))
			for _, t := range existingTasks {
				byID[t.ID] = t
			}
			for i := range cmd.Tasks {
				input := &cmd.Tasks[i]
				if input.ID == nil {
					return nil, workOrderParamError("盘点纠正任务缺少原任务编号")
				}
				t, ok := byID[*input.ID]
				if !ok {
					return nil, workOrderParamError("盘点纠正任务编号不匹配")
				}
				delete(byID, *input.ID)
				input.TaskType = t.TaskType
				input.Payload = t.Payload
				input.ExecutionMode = t.ExecutionMode
			}
		}
		now := time.Now().UTC()
		tasks, kind, requiresChange, err := s.buildTasks(ctx, order.ID, actor, cmd.Tasks, &tmpl, now, order.StocktakeID != nil, existingTasks)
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
		if err := s.checkRenewalConflicts(ctx, order.ID, tasks); err != nil {
			return nil, err
		}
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
	committed := false
	order, err := s.runTx(ctx, actor, "work_orders.submit", key, map[string]any{"id": id, "cmd": cmd}, func(ctx context.Context) (*domain.MountOrder, error) {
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
		if err := s.checkRenewalConflicts(ctx, order.ID, tasks); err != nil {
			return nil, err
		}
		snap := order.WorkflowSnapshot.Data()
		now := time.Now().UTC()

		if snap.ApprovalMode == "none" {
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
			if err := s.repo.RecordAction(ctx, &domain.MountAction{
				OrderID: order.ID, ActionType: "submit", ActorID: actor, FromState: domain.MountDraft, ToState: domain.MountSubmitted, CreatedAt: now,
			}); err != nil {
				return nil, err
			}
			approveAction := &domain.MountAction{
				ID: newServiceUUID(), OrderID: order.ID, ActionType: "approve", ActorID: actor,
				FromState: domain.MountSubmitted, ToState: domain.MountApproved, Comment: "免审批流程自动通过并预占", CreatedAt: now,
			}
			if err := s.repo.RecordAction(ctx, approveAction); err != nil {
				return nil, err
			}
			expiresAt, err := s.reserveOrderResources(ctx, env, order, tasks, approveAction, proj, now)
			if err != nil {
				return nil, err
			}
			if err := s.repo.UpdateOrderState(ctx, order, order.Version, map[string]any{
				"state":                  domain.MountApproved,
				"submitted_by":           actor,
				"submitted_at":           now,
				"approved_at":            now,
				"reserved_at":            now,
				"reservation_expires_at": expiresAt,
			}); err != nil {
				return nil, err
			}
			if err := s.repo.ReplaceApprovalSteps(ctx, order.ID, nil); err != nil {
				return nil, err
			}
			if err := s.startOrderExecution(ctx, actor, order, tasks, now); err != nil {
				return nil, err
			}
			_, updatedTasks, err := s.repo.Order(ctx, id)
			if err != nil {
				return nil, err
			}
			order.Tasks = updatedTasks
			committed = true
			return order, nil
		}

		env, err := s.loadProjectionEnv(ctx, order.ID, tasks)
		if err != nil {
			return nil, err
		}
		proj, _ := EvaluateProjection(s.registry, order.State, tasks, env, nil, false)
		if len(proj.InternalIssues) > 0 {
			return nil, issueConflictError(proj.InternalIssues)
		}
		if err := s.repo.UpdateOrderState(ctx, order, order.Version, map[string]any{
			"state":        domain.MountSubmitted,
			"submitted_by": actor,
			"submitted_at": now,
		}); err != nil {
			return nil, err
		}
		steps := make([]domain.WorkOrderApprovalStep, 0, max(1, len(snap.ApprovalSteps)))
		if len(snap.ApprovalSteps) == 0 {
			steps = append(steps, domain.WorkOrderApprovalStep{
				ID: newServiceUUID(), OrderID: order.ID, StepOrder: 1, StepName: "工单资源审批",
				Mode: "single", ApproverRoles: []string{}, State: "pending", CreatedAt: now,
			})
		} else {
			for i, st := range snap.ApprovalSteps {
				stepOrder := st.StepOrder
				if stepOrder <= 0 {
					stepOrder = i + 1
				}
				stepMode := st.Mode
				if stepMode == "" {
					stepMode = snap.ApprovalMode
				}
				if stepMode == "" || stepMode == "none" {
					stepMode = "single"
				}
				roles := st.ApproverRoles
				if roles == nil {
					roles = []string{}
				}
				steps = append(steps, domain.WorkOrderApprovalStep{
					ID: newServiceUUID(), OrderID: order.ID, StepOrder: stepOrder, StepName: st.StepName,
					Mode: stepMode, ApproverRoles: roles, State: "pending", CreatedAt: now,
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
		committed = true
		return order, nil
	})
	if err == nil && committed {
		s.notifySubmit(ctx, actor, order)
	}
	return order, err
}

func (s *workOrderService) Withdraw(ctx context.Context, actor, id uuid.UUID, key string, cmd domain.WorkOrderCommand) (*domain.MountOrder, error) {
	committed := false
	order, err := s.runTx(ctx, actor, "work_orders.withdraw", key, map[string]any{"id": id, "cmd": cmd}, func(ctx context.Context) (*domain.MountOrder, error) {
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
		action := &domain.MountAction{
			ID: newServiceUUID(), OrderID: order.ID, ActionType: "withdraw", ActorID: actor,
			FromState: domain.MountSubmitted, ToState: domain.MountDraft, CreatedAt: now,
		}
		if err := s.repo.RecordAction(ctx, action); err != nil {
			return nil, err
		}
		if isOrderReserved(order) {
			if err := s.repo.LockTopology(ctx); err != nil {
				return nil, err
			}
			if err := s.releaseOrderReservations(ctx, order, tasks, action, now); err != nil {
				return nil, err
			}
		}
		if err := s.repo.UpdateOrderState(ctx, order, order.Version, map[string]any{
			"state":                  domain.MountDraft,
			"submitted_by":           nil,
			"submitted_at":           nil,
			"approved_by":            nil,
			"approved_at":            nil,
			"reserved_at":            nil,
			"reservation_expires_at": nil,
		}); err != nil {
			return nil, err
		}
		if err := s.repo.ReplaceApprovalSteps(ctx, order.ID, nil); err != nil {
			return nil, err
		}
		_, updatedTasks, err := s.repo.Order(ctx, id)
		if err != nil {
			return nil, err
		}
		order.Tasks = updatedTasks
		committed = true
		return order, nil
	})
	if err == nil && committed {
		s.resolveOrderNotifications(ctx, order.ID)
	}
	return order, err
}

func (s *workOrderService) Approve(ctx context.Context, actor, id uuid.UUID, key string, cmd domain.WorkOrderCommand) (*domain.MountOrder, error) {
	committed := false
	order, err := s.runTx(ctx, actor, "work_orders.approve", key, map[string]any{"id": id, "cmd": cmd}, func(ctx context.Context) (*domain.MountOrder, error) {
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

		steps, err := s.repo.ApprovalStepsWithDecisions(ctx, order.ID)
		if err != nil {
			return nil, err
		}
		stepIdx, activeStep := activePendingApprovalStep(steps)
		if activeStep == nil {
			return nil, workOrderStateError("当前没有待签核的审批步骤")
		}
		res, err := resolveStepApproval(*activeStep, activeStep.Decisions, actor, cmd.ActorRoles, cmd.IsAdmin, cmd.RoleCode)
		if err != nil {
			return nil, err
		}

		if err := s.repo.LockTopology(ctx); err != nil {
			return nil, err
		}
		env, err := s.loadProjectionEnv(ctx, order.ID, tasks)
		if err != nil {
			return nil, err
		}
		alreadyReserved := isOrderReserved(order)
		proj, preview := EvaluateProjection(s.registry, order.State, tasks, env, nil, alreadyReserved)
		if !preview.Ready {
			return nil, issueConflictError(preview.Issues)
		}

		now := time.Now().UTC()
		reason := strings.TrimSpace(cmd.Reason)
		hasMore := stepIdx+1 < len(steps)
		actionType := "approve_step"
		toState := domain.MountSubmitted
		if res.StepCompleted && !hasMore {
			actionType = "approve"
			toState = domain.MountApproved
		}
		action := &domain.MountAction{
			ID: newServiceUUID(), OrderID: order.ID, ActionType: actionType, ActorID: actor,
			FromState: domain.MountSubmitted, ToState: toState, Comment: reason, CreatedAt: now,
		}
		if err := s.repo.RecordAction(ctx, action); err != nil {
			return nil, err
		}

		if err := s.repo.RecordApprovalDecision(ctx, &domain.WorkOrderApprovalDecision{
			ID:        newServiceUUID(),
			OrderID:   order.ID,
			StepID:    activeStep.ID,
			StepOrder: activeStep.StepOrder,
			ActorID:   actor,
			RoleCode:  res.RoleCode,
			Decision:  "approved",
			Comment:   reason,
			CreatedAt: now,
		}); err != nil {
			return nil, err
		}

		updates := map[string]any{}
		if res.StepCompleted {
			if err := s.repo.UpdateApprovalStep(ctx, activeStep.ID, map[string]any{
				"state":    "approved",
				"acted_by": actor,
				"acted_at": now,
				"comment":  reason,
			}); err != nil {
				return nil, err
			}
			if !alreadyReserved {
				expiresAt, err := s.reserveOrderResources(ctx, env, order, tasks, action, proj, now)
				if err != nil {
					return nil, err
				}
				updates["reserved_at"] = now
				updates["reservation_expires_at"] = expiresAt
			}
			if !hasMore {
				updates["state"] = domain.MountApproved
				updates["approved_by"] = actor
				updates["approved_at"] = now
			}
		}

		if err := s.repo.UpdateOrderState(ctx, order, order.Version, updates); err != nil {
			return nil, err
		}
		if res.StepCompleted && !hasMore {
			if err := s.startOrderExecution(ctx, actor, order, tasks, now); err != nil {
				return nil, err
			}
		}
		_, updatedTasks, err := s.repo.Order(ctx, id)
		if err != nil {
			return nil, err
		}
		order.Tasks = updatedTasks
		committed = true
		return order, nil
	})
	if err == nil && committed {
		s.notifyApprove(ctx, actor, order)
	}
	return order, err
}

func (s *workOrderService) Reject(ctx context.Context, actor, id uuid.UUID, key string, cmd domain.WorkOrderCommand) (*domain.MountOrder, error) {
	committed := false
	order, err := s.runTx(ctx, actor, "work_orders.reject", key, map[string]any{"id": id, "cmd": cmd}, func(ctx context.Context) (*domain.MountOrder, error) {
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
		steps, err := s.repo.ApprovalStepsWithDecisions(ctx, order.ID)
		if err != nil {
			return nil, err
		}
		stepIdx, activeStep := activePendingApprovalStep(steps)
		var rejectedRole string
		if activeStep != nil {
			res, err := resolveStepApproval(*activeStep, activeStep.Decisions, actor, cmd.ActorRoles, cmd.IsAdmin, cmd.RoleCode)
			if err != nil {
				return nil, err
			}
			rejectedRole = res.RoleCode
		}

		now := time.Now().UTC()
		reason := strings.TrimSpace(cmd.Reason)
		action := &domain.MountAction{
			ID: newServiceUUID(), OrderID: order.ID, ActionType: "reject", ActorID: actor,
			FromState: domain.MountSubmitted, ToState: domain.MountRejected, Comment: reason, CreatedAt: now,
		}
		if err := s.repo.RecordAction(ctx, action); err != nil {
			return nil, err
		}
		if activeStep != nil {
			if err := s.repo.RecordApprovalDecision(ctx, &domain.WorkOrderApprovalDecision{
				ID:        newServiceUUID(),
				OrderID:   order.ID,
				StepID:    activeStep.ID,
				StepOrder: activeStep.StepOrder,
				ActorID:   actor,
				RoleCode:  rejectedRole,
				Decision:  "rejected",
				Comment:   reason,
				CreatedAt: now,
			}); err != nil {
				return nil, err
			}
			if err := s.repo.UpdateApprovalStep(ctx, activeStep.ID, map[string]any{
				"state":    "rejected",
				"acted_by": actor,
				"acted_at": now,
				"comment":  reason,
			}); err != nil {
				return nil, err
			}
			for i := stepIdx + 1; i < len(steps); i++ {
				if steps[i].State == "pending" {
					if err := s.repo.UpdateApprovalStep(ctx, steps[i].ID, map[string]any{
						"state": "skipped",
					}); err != nil {
						return nil, err
					}
				}
			}
		}

		if isOrderReserved(order) {
			if err := s.repo.LockTopology(ctx); err != nil {
				return nil, err
			}
			if err := s.releaseOrderReservations(ctx, order, tasks, action, now); err != nil {
				return nil, err
			}
		}

		if err := s.repo.UpdateOrderState(ctx, order, order.Version, map[string]any{
			"state":                  domain.MountRejected,
			"rejected_by":            actor,
			"rejected_at":            now,
			"rejected_reason":        reason,
			"reserved_at":            nil,
			"reservation_expires_at": nil,
		}); err != nil {
			return nil, err
		}
		_, updatedTasks, err := s.repo.Order(ctx, id)
		if err != nil {
			return nil, err
		}
		order.Tasks = updatedTasks
		committed = true
		return order, nil
	})
	if err == nil && committed {
		s.notifyReject(ctx, actor, order, cmd.Reason)
	}
	return order, err
}

func (s *workOrderService) Renew(ctx context.Context, actor, id uuid.UUID, key string, cmd domain.WorkOrderCommand) (*domain.MountOrder, error) {
	return s.runTx(ctx, actor, "work_orders.renew", key, map[string]any{"id": id, "cmd": cmd}, func(ctx context.Context) (*domain.MountOrder, error) {
		order, tasks, err := s.repo.Order(ctx, id)
		if err != nil {
			return nil, err
		}
		now := time.Now().UTC()
		canRenew := (order.State == domain.MountApproved ||
			order.State == domain.MountExecuting ||
			(order.State == domain.MountSubmitted && order.ReservedAt != nil)) &&
			order.ReservationExpiresAt != nil && order.ReservationExpiresAt.After(now)
		if !canRenew {
			return nil, workOrderStateError("仅已生效且未到期的预占可以延期")
		}
		if err := checkExpectedVersion(order.Version, cmd.ExpectedVersion); err != nil {
			return nil, err
		}
		prevState := order.State
		nextExpiry := now.Add(defaultMountReservationTTL)
		if err := s.repo.UpdateOrderState(ctx, order, order.Version, map[string]any{
			"reservation_expires_at": nextExpiry,
		}); err != nil {
			return nil, err
		}
		if err := s.repo.RecordAction(ctx, &domain.MountAction{
			OrderID: order.ID, ActionType: "renew", ActorID: actor, FromState: prevState, ToState: prevState, CreatedAt: now,
		}); err != nil {
			return nil, err
		}
		order.Tasks = tasks
		return order, nil
	})
}

func (s *workOrderService) Assign(ctx context.Context, actor, id uuid.UUID, key string, cmd domain.WorkOrderCommand) (*domain.MountOrder, error) {
	committed := false
	var assignedUserIDs []uuid.UUID
	order, err := s.runTx(ctx, actor, "work_orders.assign", key, map[string]any{"id": id, "cmd": cmd}, func(ctx context.Context) (*domain.MountOrder, error) {
		order, tasks, err := s.repo.Order(ctx, id)
		if err != nil {
			return nil, err
		}
		switch order.State {
		case domain.MountDraft, domain.MountSubmitted, domain.MountApproved, domain.MountExecuting:
		default:
			return nil, workOrderStateError("当前工单状态不支持派单或转派")
		}
		if err := checkExpectedVersion(order.Version, cmd.ExpectedVersion); err != nil {
			return nil, err
		}

		taskByID := make(map[uuid.UUID]domain.WorkOrderTask, len(tasks))
		for _, t := range tasks {
			taskByID[t.ID] = t
		}

		var targets []domain.WorkOrderTaskAssignmentInput
		if len(cmd.Assignments) > 0 {
			targets = cmd.Assignments
		} else if cmd.AssigneeID != nil || cmd.ClearAssignee {
			for _, t := range tasks {
				if t.State == domain.TaskCompleted || t.State == domain.TaskCanceled {
					continue
				}
				targets = append(targets, domain.WorkOrderTaskAssignmentInput{
					TaskID:     t.ID,
					AssigneeID: cmd.AssigneeID,
				})
			}
			if len(targets) == 0 {
				return nil, workOrderStateError("当前工单没有可指派的活跃子任务")
			}
		} else {
			return nil, workOrderParamError("请指定目标执行人或任务派单明细")
		}

		canManageAny := cmd.IsAdmin || cmd.CanPlan || cmd.CanApprove
		now := time.Now().UTC()
		seenTask := make(map[uuid.UUID]bool, len(targets))
		for _, item := range targets {
			if seenTask[item.TaskID] {
				return nil, workOrderParamError("存在重复的任务派单明细")
			}
			seenTask[item.TaskID] = true
			task, ok := taskByID[item.TaskID]
			if !ok {
				return nil, workOrderParamError("指定派单的子任务不属于当前工单")
			}
			if task.State == domain.TaskCompleted || task.State == domain.TaskCanceled {
				return nil, workOrderStateError(fmt.Sprintf("任务「%s」已结束或撤销，不能更改执行人", task.Title))
			}
			if !canManageAny {
				if task.AssigneeID == nil || *task.AssigneeID != actor {
					return nil, coreerrors.ErrPermissionDenied.WithMessage("仅调度/审批人或当前任务执行人可进行派单或转派")
				}
				if item.ExecutorRoles != nil {
					return nil, coreerrors.ErrPermissionDenied.WithMessage("仅调度或审批人可调整任务执行角色")
				}
			}

			roles := []string(task.ExecutorRoles)
			if item.ExecutorRoles != nil {
				roles = *item.ExecutorRoles
			}
			cleanRoles, err := s.validateTaskAssignment(ctx, item.AssigneeID, roles)
			if err != nil {
				return nil, err
			}

			updates := map[string]any{}
			if item.ExecutorRoles != nil {
				updates["executor_roles"] = datatypes.NewJSONSlice(cleanRoles)
			}
			if item.AssigneeID != nil && *item.AssigneeID != uuid.Nil {
				updates["assignee_id"] = *item.AssigneeID
				updates["assigned_by"] = actor
				updates["assigned_at"] = now
				assignedUserIDs = append(assignedUserIDs, *item.AssigneeID)
			} else {
				updates["assignee_id"] = nil
				updates["assigned_by"] = nil
				updates["assigned_at"] = nil
			}
			if err := s.repo.UpdateTask(ctx, task.ID, updates); err != nil {
				return nil, err
			}
		}

		comment := strings.TrimSpace(cmd.Reason)
		if comment == "" {
			if cmd.ClearAssignee || (len(targets) > 0 && targets[0].AssigneeID == nil) {
				comment = fmt.Sprintf("将 %d 个子任务释放回待认领池", len(targets))
			} else {
				comment = fmt.Sprintf("更新了 %d 个子任务的执行人指派", len(targets))
			}
		}
		if err := s.repo.RecordAction(ctx, &domain.MountAction{
			OrderID: order.ID, ActionType: "assign", ActorID: actor,
			FromState: order.State, ToState: order.State, Comment: comment, CreatedAt: now,
		}); err != nil {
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
		committed = true
		return order, nil
	})
	if err == nil && committed {
		s.notifyAssign(ctx, actor, order, assignedUserIDs)
	}
	return order, err
}

func (s *workOrderService) ClaimTask(ctx context.Context, actor, id, taskID uuid.UUID, key string, cmd domain.WorkOrderCommand) (*domain.MountOrder, error) {
	return s.runTx(ctx, actor, "work_orders.claim_task", key, map[string]any{"id": id, "task_id": taskID, "cmd": cmd}, func(ctx context.Context) (*domain.MountOrder, error) {
		order, tasks, err := s.repo.Order(ctx, id)
		if err != nil {
			return nil, err
		}
		if order.State != domain.MountApproved && order.State != domain.MountExecuting {
			return nil, workOrderStateError("仅已批准或执行中的工单支持认领任务")
		}
		if err := checkExpectedVersion(order.Version, cmd.ExpectedVersion); err != nil {
			return nil, err
		}
		var target *domain.WorkOrderTask
		for i := range tasks {
			if tasks[i].ID == taskID {
				target = &tasks[i]
				break
			}
		}
		if target == nil {
			return nil, domain.ErrManagedNotFound
		}
		if target.State == domain.TaskCompleted || target.State == domain.TaskCanceled {
			return nil, workOrderStateError("已完成或已撤销的任务不可认领")
		}
		if target.AssigneeID != nil {
			return nil, workOrderStateError("该任务已被指派或认领")
		}
		if len(target.ExecutorRoles) > 0 && !cmd.IsAdmin && !actorMatchesAnyRole(cmd.ActorRoles, target.ExecutorRoles) {
			return nil, coreerrors.ErrPermissionDenied.WithMessage("当前账号未匹配该任务的执行角色")
		}
		now := time.Now().UTC()
		claimed, err := s.repo.ClaimTask(ctx, target.ID, actor, now)
		if err != nil {
			return nil, err
		}
		if !claimed {
			return nil, workOrderStateError("该任务已被其他人抢先认领")
		}
		if err := s.repo.RecordAction(ctx, &domain.MountAction{
			OrderID: order.ID, ActionType: "claim_task", ActorID: actor,
			FromState: order.State, ToState: order.State,
			Comment: fmt.Sprintf("认领子任务「%s」", target.Title), CreatedAt: now,
		}); err != nil {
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

func (s *workOrderService) Start(ctx context.Context, actor, id uuid.UUID, key string, cmd domain.WorkOrderCommand) (*domain.MountOrder, error) {
	committed := false
	order, err := s.runTx(ctx, actor, "work_orders.start", key, map[string]any{"id": id, "cmd": cmd}, func(ctx context.Context) (*domain.MountOrder, error) {
		order, tasks, err := s.repo.Order(ctx, id)
		if err != nil {
			return nil, err
		}
		if s.requiresChange(tasks) && !cmd.CanChange {
			return nil, coreerrors.ErrPermissionDenied.WithMessage("办理变更类工单需要 work-orders:change 权限")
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
		if err := s.startOrderExecution(ctx, actor, order, tasks, now); err != nil {
			return nil, err
		}
		_, updatedTasks, err := s.repo.Order(ctx, id)
		if err != nil {
			return nil, err
		}
		order.Tasks = updatedTasks
		committed = true
		return order, nil
	})
	if err == nil && committed {
		s.notifyReadyTaskAssignees(ctx, actor, order)
	}
	return order, err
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

		taskByID := make(map[uuid.UUID]*domain.WorkOrderTask, len(tasks))
		for i := range tasks {
			taskByID[tasks[i].ID] = &tasks[i]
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
		autoAssignedTasks := make(map[uuid.UUID]bool)
		for _, fIn := range cmd.Facts {
			task, ok := taskByID[fIn.TaskID]
			if !ok {
				return nil, workOrderParamError("执行结果关联的任务不存在于当前工单")
			}
			if task.State == domain.TaskCanceled {
				return nil, workOrderStateError("已撤销的任务不能再登记执行结果")
			}
			if task.AssigneeID != nil {
				if *task.AssigneeID != actor && !cmd.IsAdmin {
					return nil, coreerrors.ErrPermissionDenied.WithMessage("该任务已指派给其他执行人")
				}
			} else {
				if len(task.ExecutorRoles) > 0 && !cmd.IsAdmin && !actorMatchesAnyRole(cmd.ActorRoles, task.ExecutorRoles) {
					return nil, coreerrors.ErrPermissionDenied.WithMessage("当前账号未匹配该任务的执行角色")
				}
				actorCopy := actor
				task.AssigneeID = &actorCopy
				autoAssignedTasks[task.ID] = true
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
			fact, err := h.ValidateFact(ctx, s.repo, order, *task, action.ID, fIn, actor, latestMap, now)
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
			if autoAssignedTasks[t.ID] {
				updates["assignee_id"] = actor
				updates["assigned_by"] = actor
				updates["assigned_at"] = now
			}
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
		if err := s.advanceExecutionWaves(ctx, actor, order, tasks, now); err != nil {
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
			fields["reserved_at"] = nil
			fields["reservation_expires_at"] = nil
		} else if !needsReservation {
			fields["reservation_expires_at"] = nil
		}
		if err := s.repo.UpdateOrderState(ctx, order, order.Version, fields); err != nil {
			return nil, err
		}
		if len(remaining) > 0 && order.State == domain.MountExecuting {
			if err := s.advanceExecutionWaves(ctx, actor, order, remaining, now); err != nil {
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
	committed := false
	order, err := s.runTx(ctx, actor, "work_orders.submit_acceptance", key, map[string]any{"id": id, "cmd": cmd}, func(ctx context.Context) (*domain.MountOrder, error) {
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
		if order.WorkflowSnapshot.Data().AutoAccept {
			if err := s.acceptOrderInTx(ctx, actor, order, tasks, "流程配置自动验收归档", now); err != nil {
				return nil, err
			}
		}
		_, updatedTasks, err := s.repo.Order(ctx, id)
		if err != nil {
			return nil, err
		}
		order.Tasks = updatedTasks
		committed = true
		return order, nil
	})
	if err == nil && committed {
		s.notifySubmitAcceptance(ctx, actor, order)
	}
	return order, err
}

func (s *workOrderService) ReturnExecution(ctx context.Context, actor, id uuid.UUID, key string, cmd domain.WorkOrderCommand) (*domain.MountOrder, error) {
	committed := false
	order, err := s.runTx(ctx, actor, "work_orders.return", key, map[string]any{"id": id, "cmd": cmd}, func(ctx context.Context) (*domain.MountOrder, error) {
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
		committed = true
		return order, nil
	})
	if err == nil && committed {
		s.notifyReturnExecution(ctx, actor, order, cmd.Reason)
	}
	return order, err
}

func (s *workOrderService) Accept(ctx context.Context, actor, id uuid.UUID, key string, cmd domain.WorkOrderCommand) (*domain.MountOrder, error) {
	committed := false
	order, err := s.runTx(ctx, actor, "work_orders.accept", key, map[string]any{"id": id, "cmd": cmd}, func(ctx context.Context) (*domain.MountOrder, error) {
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
		if order.AcceptanceSubmittedBy != nil && *order.AcceptanceSubmittedBy == actor {
			return nil, coreerrors.ErrPermissionDenied.WithMessage("参与现场执行或提交验收的账号不可自验")
		}
		execActors, err := s.repo.OrderExecutionActorIDs(ctx, order.ID)
		if err != nil {
			return nil, err
		}
		if slices.Contains(execActors, actor) {
			return nil, coreerrors.ErrPermissionDenied.WithMessage("参与现场执行或提交验收的账号不可自验")
		}
		if acceptorRoles := order.WorkflowSnapshot.Data().AcceptorRoles; len(acceptorRoles) > 0 && !cmd.IsAdmin && !actorMatchesAnyRole(cmd.ActorRoles, acceptorRoles) {
			return nil, coreerrors.ErrPermissionDenied.WithMessage("当前账号未匹配流程要求的验收角色")
		}
		if err := s.acceptOrderInTx(ctx, actor, order, tasks, strings.TrimSpace(cmd.Reason), time.Now().UTC()); err != nil {
			return nil, err
		}
		order.Tasks = tasks
		committed = true
		return order, nil
	})
	if err == nil && committed {
		s.notifyAccept(ctx, actor, order)
	}
	return order, err
}

func (s *workOrderService) Cancel(ctx context.Context, actor, id uuid.UUID, key string, cmd domain.WorkOrderCommand) (*domain.MountOrder, error) {
	committed := false
	order, err := s.runTx(ctx, actor, "work_orders.cancel", key, map[string]any{"id": id, "cmd": cmd}, func(ctx context.Context) (*domain.MountOrder, error) {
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
		reserved := isOrderReserved(order)
		reason := strings.TrimSpace(cmd.Reason)
		if reserved && reason == "" {
			return nil, workOrderParamError("撤销已预占或执行中的工单请填写原因")
		}

		if reserved {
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
		}

		now := time.Now().UTC()
		action := &domain.MountAction{
			ID: newServiceUUID(), OrderID: order.ID, ActionType: "cancel", ActorID: actor,
			FromState: order.State, ToState: domain.MountCanceled, Comment: reason, CreatedAt: now,
		}
		if err := s.repo.RecordAction(ctx, action); err != nil {
			return nil, err
		}

		if reserved {
			if err := s.releaseOrderReservations(ctx, order, tasks, action, now); err != nil {
				return nil, err
			}
		}
		if order.State == domain.MountSubmitted {
			if steps, err := s.repo.ApprovalStepsWithDecisions(ctx, order.ID); err == nil {
				for _, st := range steps {
					if st.State == "pending" {
						if err := s.repo.UpdateApprovalStep(ctx, st.ID, map[string]any{"state": "skipped"}); err != nil {
							return nil, err
						}
					}
				}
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
			"reserved_at":            nil,
			"reservation_expires_at": nil,
		}); err != nil {
			return nil, err
		}
		_, updatedTasks, err := s.repo.Order(ctx, id)
		if err != nil {
			return nil, err
		}
		order.Tasks = updatedTasks
		committed = true
		return order, nil
	})
	if err == nil && committed {
		s.notifyCancel(ctx, actor, order, cmd.Reason)
	}
	return order, err
}

func (s *workOrderService) Expire(ctx context.Context) error {
	now := time.Now().UTC()
	ids, err := s.repo.ExpiredApprovedOrders(ctx, now, 20)
	if err != nil {
		return err
	}
	for _, id := range ids {
		expired := false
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
			hasFacts, err := s.repo.OrderHasFacts(txCtx, id)
			if err != nil {
				return err
			}
			validState := order.State == domain.MountApproved || order.State == domain.MountSubmitted || (order.State == domain.MountExecuting && !hasFacts)
			if !validState || order.ReservationExpiresAt == nil || order.ReservationExpiresAt.After(now) {
				return nil
			}
			prevState := order.State
			action := &domain.MountAction{
				ID: newServiceUUID(), OrderID: order.ID, ActionType: "expire", ActorID: order.CreatedBy,
				FromState: prevState, ToState: domain.MountDraft, Comment: "预占到期自动释放退回草稿", CreatedAt: now,
			}
			if err := s.repo.RecordAction(txCtx, action); err != nil {
				return err
			}
			if err := s.releaseOrderReservations(txCtx, order, tasks, action, now); err != nil {
				return err
			}
			for _, task := range tasks {
				if task.State != domain.TaskCanceled {
					if err := s.repo.UpdateTask(txCtx, task.ID, map[string]any{
						"state":            domain.TaskPending,
						"auto_exec_status": "",
						"auto_exec_error":  "",
						"started_at":       nil,
						"completed_at":     nil,
					}); err != nil {
						return err
					}
				}
			}
			if err := s.repo.ReplaceApprovalSteps(txCtx, order.ID, nil); err != nil {
				return err
			}
			if err := s.repo.UpdateOrderState(txCtx, order, order.Version, map[string]any{
				"state":                  domain.MountDraft,
				"reserved_at":            nil,
				"reservation_expires_at": nil,
				"submitted_by":           nil,
				"submitted_at":           nil,
				"approved_by":            nil,
				"approved_at":            nil,
				"started_by":             nil,
				"started_at":             nil,
			}); err != nil {
				return err
			}
			expired = true
			return nil
		}); err != nil {
			return err
		}
		if expired {
			s.resolveOrderNotifications(ctx, id)
		}
	}
	return nil
}

func (s *workOrderService) reserveOrderResources(
	ctx context.Context,
	env *ProjectionEnv,
	order *domain.MountOrder,
	tasks []domain.WorkOrderTask,
	action *domain.MountAction,
	proj *OrderProjection,
	now time.Time,
) (*time.Time, error) {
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
	if !needsReservation {
		return nil, nil
	}
	t := now.Add(defaultMountReservationTTL)
	return &t, nil
}

func (s *workOrderService) releaseOrderReservations(
	ctx context.Context,
	order *domain.MountOrder,
	tasks []domain.WorkOrderTask,
	action *domain.MountAction,
	now time.Time,
) error {
	env, err := s.loadProjectionEnv(ctx, order.ID, tasks)
	if err != nil {
		return err
	}
	sorted := sortTasks(tasks)
	for i := len(sorted) - 1; i >= 0; i-- {
		task := sorted[i]
		if task.State == domain.TaskCanceled {
			continue
		}
		if h, ok := s.registry.Get(task.TaskType); ok {
			if err := h.Release(ctx, s.repo, env, order, task, action, now); err != nil {
				return err
			}
		}
	}
	if _, err := s.repo.ReleaseOrderIPAllocations(ctx, order.ID); err != nil {
		return err
	}
	if err := s.repo.ReleaseOrderRackUnits(ctx, order.ID); err != nil {
		return err
	}
	if err := s.repo.ReleaseOrderPartClaims(ctx, order.ID); err != nil {
		return err
	}
	return s.repo.ReleaseAllOrderClaims(ctx, order.ID)
}

func (s *workOrderService) startOrderExecution(
	ctx context.Context,
	actor uuid.UUID,
	order *domain.MountOrder,
	tasks []domain.WorkOrderTask,
	now time.Time,
) error {
	fromState := order.State
	if fromState == "" {
		fromState = domain.MountApproved
	}
	if err := s.repo.UpdateOrderState(ctx, order, order.Version, map[string]any{
		"state":      domain.MountExecuting,
		"started_by": actor,
		"started_at": now,
	}); err != nil {
		return err
	}
	if err := s.repo.RecordAction(ctx, &domain.MountAction{
		OrderID: order.ID, ActionType: "start", ActorID: actor, FromState: fromState, ToState: domain.MountExecuting, CreatedAt: now,
	}); err != nil {
		return err
	}
	return s.advanceExecutionWaves(ctx, actor, order, tasks, now)
}

func (s *workOrderService) acceptOrderInTx(
	ctx context.Context,
	actor uuid.UUID,
	order *domain.MountOrder,
	tasks []domain.WorkOrderTask,
	comment string,
	now time.Time,
) error {
	if err := s.repo.LockTopology(ctx); err != nil {
		return err
	}
	facts, err := s.repo.LatestFacts(ctx, order.ID)
	if err != nil {
		return err
	}
	latestMap := buildFactMap(facts)
	env, err := s.loadProjectionEnv(ctx, order.ID, tasks)
	if err != nil {
		return err
	}
	proj, preview := EvaluateProjection(s.registry, order.State, tasks, env, latestMap, true)
	if !preview.Ready {
		return issueConflictError(preview.Issues)
	}
	action := &domain.MountAction{
		ID: newServiceUUID(), OrderID: order.ID, ActionType: "accept", ActorID: actor,
		FromState: domain.MountAcceptancePending, ToState: domain.MountCompleted, Comment: comment, CreatedAt: now,
	}
	if err := s.repo.RecordAction(ctx, action); err != nil {
		return err
	}
	for _, task := range sortTasks(tasks) {
		if task.State == domain.TaskCanceled {
			continue
		}
		h, ok := s.registry.Get(task.TaskType)
		if !ok {
			return workOrderParamError("未知任务类型: " + task.TaskType)
		}
		if !h.IsComplete(task, latestMap) {
			return workOrderStateError(fmt.Sprintf("任务「%s」未完成全部现场执行", task.Title))
		}
		if err := h.Apply(ctx, s.repo, env, order, task, action, latestMap, proj, now); err != nil {
			return err
		}
	}
	if err := s.repo.ReleaseAllOrderClaims(ctx, order.ID); err != nil {
		return err
	}
	if err := s.repo.ReleaseOrderPartClaims(ctx, order.ID); err != nil {
		return err
	}
	return s.repo.UpdateOrderState(ctx, order, order.Version, map[string]any{
		"state":                  domain.MountCompleted,
		"completed_by":           actor,
		"completed_at":           now,
		"reservation_expires_at": nil,
	})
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

func (s *workOrderService) validateTaskAssignment(ctx context.Context, assigneeID *uuid.UUID, executorRoles []string) ([]string, error) {
	roles := make([]string, 0, len(executorRoles))
	seen := make(map[string]bool, len(executorRoles))
	for _, raw := range executorRoles {
		rc := strings.TrimSpace(raw)
		if rc == "" || seen[rc] {
			continue
		}
		seen[rc] = true
		roles = append(roles, rc)
	}
	if len(roles) > 0 && s.repo != nil {
		existing, err := s.repo.ExistingRoleCodes(ctx, roles)
		if err != nil {
			return nil, err
		}
		for _, rc := range roles {
			if !existing[rc] {
				return nil, workOrderParamError("指定执行角色不存在或已删除: " + rc)
			}
		}
	}
	if assigneeID != nil && *assigneeID != uuid.Nil && s.repo != nil {
		execUser, err := s.repo.ActiveExecutorUser(ctx, *assigneeID)
		if err != nil {
			if errors.Is(err, domain.ErrManagedNotFound) {
				return nil, workOrderParamError("所选执行人不存在、已停用或不具备工单执行权限")
			}
			return nil, err
		}
		if len(roles) > 0 && !slices.Contains(execUser.Roles, domain.AdminRoleCode) && !actorMatchesAnyRole(execUser.Roles, roles) {
			return nil, workOrderParamError("所选执行人未匹配该任务要求的执行角色")
		}
	}
	return roles, nil
}

func actorMatchesAnyRole(actorRoles, allowed []string) bool {
	if len(allowed) == 0 {
		return true
	}
	set := make(map[string]bool, len(actorRoles))
	for _, r := range actorRoles {
		if trimmed := strings.TrimSpace(r); trimmed != "" {
			set[trimmed] = true
		}
	}
	for _, req := range allowed {
		if set[req] {
			return true
		}
	}
	return false
}

func (s *workOrderService) buildTasks(ctx context.Context, orderID, actor uuid.UUID, inputs []domain.WorkOrderTaskInput, tmpl *domain.WorkflowTemplate, now time.Time, fromStocktake bool, existingTasks []domain.WorkOrderTask) ([]domain.WorkOrderTask, string, bool, error) {
	if len(inputs) == 0 || (!fromStocktake && len(inputs) > 64) {
		return nil, "", false, workOrderParamError("工单至少须包含 1 个且不超过 64 个子任务")
	}
	allowed := make(map[string]bool, len(tmpl.TaskTypes))
	for _, tt := range tmpl.TaskTypes {
		allowed[tt] = true
	}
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
		if in.TaskType == domain.TaskCabling {
			plan, e := planCable(ctx, s.repo.AssetRecords(ctx).Cabling, domain.WorkOrderTask{Payload: normalized})
			if e != nil {
				return nil, "", false, e
			}
			plan.input.Label = plan.summary
			plan.input.Origin = nil
			if plan.release != uuid.Nil {
				plan.input.Origin = &plan.release
			}
			_, normalized, err = marshalTaskPayload[domain.CabWork](plan.input)
			if err != nil {
				return nil, "", false, err
			}
		}
		if in.TaskType == domain.TaskDeviceConfiguration {
			normalized, err = s.captureRepairCoverage(ctx, normalized, now, existingTasks)
			if err != nil {
				return nil, "", false, err
			}
		}
		cleanRoles, err := s.validateTaskAssignment(ctx, in.AssigneeID, in.ExecutorRoles)
		if err != nil {
			return nil, "", false, err
		}
		execMode := strings.TrimSpace(in.ExecutionMode)
		if execMode == "" {
			execMode = h.Descriptor().DefaultExecutionMode
		}
		if execMode == "" {
			execMode = domain.ExecutionModeManual
		}
		if execMode != domain.ExecutionModeManual && execMode != domain.ExecutionModeAuto {
			return nil, "", false, workOrderParamError("无效的任务执行方式: " + execMode)
		}
		if execMode == domain.ExecutionModeAuto && !h.Descriptor().SupportsAutoExecute {
			return nil, "", false, workOrderParamError(fmt.Sprintf("任务类型 %s 不支持自动执行", h.Descriptor().Name))
		}
		var assigneeID, assignedBy *uuid.UUID
		var assignedAt *time.Time
		if in.AssigneeID != nil && *in.AssigneeID != uuid.Nil {
			aid := *in.AssigneeID
			by := actor
			at := now
			assigneeID = &aid
			assignedBy = &by
			assignedAt = &at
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
			ID:            tid,
			OrderID:       orderID,
			TaskType:      in.TaskType,
			StageOrder:    stage,
			Sequence:      seq,
			Title:         title,
			Payload:       normalized,
			State:         domain.TaskPending,
			ExecutionMode: execMode,
			ExecutorRoles: datatypes.NewJSONSlice(cleanRoles),
			AssigneeID:    assigneeID,
			AssignedBy:    assignedBy,
			AssignedAt:    assignedAt,
			CreatedAt:     now,
			UpdatedAt:     now,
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

func (s *workOrderService) advanceExecutionWaves(
	ctx context.Context,
	actor uuid.UUID,
	order *domain.MountOrder,
	tasks []domain.WorkOrderTask,
	now time.Time,
) error {
	var env *ProjectionEnv
	var latestMap map[string]domain.MountExecutionFact
	for {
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

		var autoCandidates []*domain.WorkOrderTask
		for i := range tasks {
			t := &tasks[i]
			if t.StageOrder != minWave {
				continue
			}
			if t.State == domain.TaskPending {
				if err := s.repo.UpdateTask(ctx, t.ID, map[string]any{"state": domain.TaskReady}); err != nil {
					return err
				}
				t.State = domain.TaskReady
			}
			if t.State == domain.TaskReady && t.ExecutionMode == domain.ExecutionModeAuto && t.AutoExecStatus != "failed" {
				autoCandidates = append(autoCandidates, t)
			}
		}
		if len(autoCandidates) == 0 {
			return nil
		}

		if env == nil {
			var err error
			env, err = s.loadProjectionEnv(ctx, order.ID, tasks)
			if err != nil {
				return err
			}
			facts, err := s.repo.LatestFacts(ctx, order.ID)
			if err != nil {
				return err
			}
			latestMap = buildFactMap(facts)
		}

		progressed := false
		for _, t := range autoCandidates {
			h, ok := s.registry.Get(t.TaskType)
			if !ok {
				continue
			}
			autoExec, ok := h.(AutoTaskExecutor)
			if !ok {
				continue
			}
			action := &domain.MountAction{
				ID:         newServiceUUID(),
				OrderID:    order.ID,
				TaskID:     &t.ID,
				ActionType: "auto_execute",
				ActorID:    actor,
				FromState:  t.State,
				ToState:    domain.TaskCompleted,
				Comment:    fmt.Sprintf("系统自动执行任务「%s」", t.Title),
				CreatedAt:  now,
			}
			generatedFacts, execErr := autoExec.AutoExecute(ctx, s.repo, env, order, *t, action.ID, actor, latestMap, now)
			if execErr != nil {
				errText := execErr.Error()
				if utf8.RuneCountInString(errText) > 512 {
					errText = string([]rune(errText)[:512])
				}
				if err := s.repo.UpdateTask(ctx, t.ID, map[string]any{
					"auto_exec_status": "failed",
					"auto_exec_error":  errText,
				}); err != nil {
					return err
				}
				t.AutoExecStatus = "failed"
				t.AutoExecError = errText
				continue
			}
			if err := s.repo.RecordAction(ctx, action); err != nil {
				return err
			}
			for i := range generatedFacts {
				if err := s.repo.UpsertLatestFact(ctx, &generatedFacts[i]); err != nil {
					return err
				}
				latestMap[factLookupKey(generatedFacts[i].TaskID, generatedFacts[i].SubjectKey)] = generatedFacts[i]
			}
			updates := map[string]any{
				"auto_exec_status": "succeeded",
				"auto_exec_error":  "",
			}
			if t.StartedAt == nil {
				updates["started_at"] = now
				t.StartedAt = &now
			}
			if h.IsComplete(*t, latestMap) {
				updates["state"] = domain.TaskCompleted
				updates["completed_at"] = now
				t.State = domain.TaskCompleted
				t.CompletedAt = &now
				progressed = true
			} else {
				updates["state"] = domain.TaskExecuting
				t.State = domain.TaskExecuting
			}
			t.AutoExecStatus = "succeeded"
			t.AutoExecError = ""
			if err := s.repo.UpdateTask(ctx, t.ID, updates); err != nil {
				return err
			}
		}
		if !progressed {
			return nil
		}
	}
}

func (s *workOrderService) loadProjectionEnv(ctx context.Context, orderID uuid.UUID, tasks []domain.WorkOrderTask) (*ProjectionEnv, error) {
	env := &ProjectionEnv{CabPlans: make(map[uuid.UUID]cabPlan),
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
	var wiringDevices []uuid.UUID

	for _, t := range tasks {
		if t.State == domain.TaskCanceled {
			continue
		}
		switch t.TaskType {
		case domain.TaskCabling:
			plan, err := planCable(ctx, s.repo.AssetRecords(ctx).Cabling, t)
			if err != nil {
				return nil, err
			}
			env.CabPlans[t.ID] = plan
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
					wiringDevices = append(wiringDevices, item.DeviceID)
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
					wiringDevices = append(wiringDevices, item.DeviceID)
					deviceIDs = append(deviceIDs, item.DeviceID)
				}
			}
		}
	}

	if len(wiringDevices) > 0 {
		rows, e := s.repo.AssetRecords(ctx).Cabling.DeviceWiring(ctx, wiringDevices)
		if e != nil {
			return nil, e
		}
		env.Wiring = map[uuid.UUID][]domain.CabWiring{}
		for _, row := range rows {
			env.Wiring[row.DeviceID] = append(env.Wiring[row.DeviceID], row)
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

func isOrderReserved(order *domain.MountOrder) bool {
	if order == nil {
		return false
	}
	return order.ReservedAt != nil || isOrderReservedState(order.State)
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

func (s *workOrderService) resolveOrderNotifications(ctx context.Context, orderID uuid.UUID, eventTypes ...string) {
	if s.notifs == nil || orderID == uuid.Nil {
		return
	}
	_ = s.notifs.ResolveResource(ctx, "work_order", orderID, eventTypes...)
}

func (s *workOrderService) makeOrderNotification(
	recipientID uuid.UUID,
	order *domain.MountOrder,
	eventType, title, body string,
	actionRequired bool,
	extra map[string]any,
) domain.Notification {
	oid := order.ID
	payload := map[string]any{
		"order_id":      order.ID.String(),
		"order_number":  order.Number,
		"order_title":   order.Title,
		"order_version": order.Version,
		"state":         order.State,
	}
	for k, v := range extra {
		payload[k] = v
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		raw = []byte("{}")
	}
	actionState := ""
	if actionRequired {
		actionState = domain.NotificationActionPending
	}
	return domain.Notification{
		ID:             newServiceUUID(),
		RecipientID:    recipientID,
		Category:       domain.NotificationCategoryWorkOrder,
		EventType:      eventType,
		Title:          title,
		Body:           body,
		ResourceType:   "work_order",
		ResourceID:     &oid,
		ActionURL:      "/work-orders/" + order.ID.String(),
		Payload:        datatypes.JSON(raw),
		ActionRequired: actionRequired,
		ActionState:    actionState,
		CreatedAt:      time.Now().UTC(),
	}
}

func (s *workOrderService) sendOrderNotifications(ctx context.Context, items []domain.Notification) {
	if s.notifs == nil || len(items) == 0 {
		return
	}
	_ = s.notifs.Send(ctx, items)
}

func (s *workOrderService) notifySubmit(ctx context.Context, actor uuid.UUID, order *domain.MountOrder) {
	if s.notifs == nil || order == nil {
		return
	}
	s.resolveOrderNotifications(ctx, order.ID)
	if order.State == domain.MountSubmitted {
		steps, err := s.repo.ApprovalStepsWithDecisions(ctx, order.ID)
		if err != nil {
			return
		}
		_, active := activePendingApprovalStep(steps)
		if active == nil {
			return
		}
		recipients, err := s.repo.EligibleUserIDsByPermissionAndRoles(
			ctx,
			[]string{"work-orders:approve", "api:POST:/api/v1/work-orders/:id/approve"},
			[]string(active.ApproverRoles),
			[]uuid.UUID{actor},
		)
		if err != nil || len(recipients) == 0 {
			return
		}
		items := make([]domain.Notification, 0, len(recipients))
		for _, rid := range recipients {
			items = append(items, s.makeOrderNotification(
				rid,
				order,
				domain.NotificationEventApprovalRequired,
				fmt.Sprintf("待批准工单 %s：%s", order.Number, order.Title),
				fmt.Sprintf("审批节点「%s」等待您确认允许执行。", active.StepName),
				true,
				map[string]any{
					"step_order": active.StepOrder,
					"step_name":  active.StepName,
					"task_count": len(order.Tasks),
				},
			))
		}
		s.sendOrderNotifications(ctx, items)
		return
	}
	if order.State == domain.MountExecuting {
		s.notifyReadyTaskAssignees(ctx, actor, order)
	}
}

func (s *workOrderService) notifyApprove(ctx context.Context, actor uuid.UUID, order *domain.MountOrder) {
	if s.notifs == nil || order == nil {
		return
	}
	s.resolveOrderNotifications(ctx, order.ID, domain.NotificationEventApprovalRequired)
	if order.State == domain.MountSubmitted {
		steps, err := s.repo.ApprovalStepsWithDecisions(ctx, order.ID)
		if err != nil {
			return
		}
		_, active := activePendingApprovalStep(steps)
		if active == nil {
			return
		}
		var excludes []uuid.UUID
		if order.SubmittedBy != nil && *order.SubmittedBy != uuid.Nil {
			excludes = append(excludes, *order.SubmittedBy)
		}
		recipients, err := s.repo.EligibleUserIDsByPermissionAndRoles(
			ctx,
			[]string{"work-orders:approve", "api:POST:/api/v1/work-orders/:id/approve"},
			[]string(active.ApproverRoles),
			excludes,
		)
		if err != nil || len(recipients) == 0 {
			return
		}
		items := make([]domain.Notification, 0, len(recipients))
		for _, rid := range recipients {
			items = append(items, s.makeOrderNotification(
				rid,
				order,
				domain.NotificationEventApprovalRequired,
				fmt.Sprintf("待批准工单 %s：%s", order.Number, order.Title),
				fmt.Sprintf("审批节点「%s」等待您确认允许执行。", active.StepName),
				true,
				map[string]any{
					"step_order": active.StepOrder,
					"step_name":  active.StepName,
					"task_count": len(order.Tasks),
				},
			))
		}
		s.sendOrderNotifications(ctx, items)
		return
	}
	if order.State == domain.MountExecuting {
		if order.CreatedBy != actor {
			s.sendOrderNotifications(ctx, []domain.Notification{
				s.makeOrderNotification(
					order.CreatedBy,
					order,
					domain.NotificationEventApproved,
					fmt.Sprintf("工单 %s 已批准并进入执行", order.Number),
					fmt.Sprintf("工单「%s」已通过执行确认，系统已解锁首波次任务。", order.Title),
					false,
					nil,
				),
			})
		}
		s.notifyReadyTaskAssignees(ctx, actor, order)
	}
}

func (s *workOrderService) notifyReadyTaskAssignees(ctx context.Context, actor uuid.UUID, order *domain.MountOrder) {
	if s.notifs == nil || order == nil {
		return
	}
	recipientSet := make(map[uuid.UUID]bool)
	var recipients []uuid.UUID
	addRecipient := func(uid uuid.UUID) {
		if uid == uuid.Nil || recipientSet[uid] {
			return
		}
		recipientSet[uid] = true
		recipients = append(recipients, uid)
	}
	for _, t := range order.Tasks {
		if t.State != domain.TaskReady && t.State != domain.TaskExecuting {
			continue
		}
		if t.AssigneeID != nil && *t.AssigneeID != uuid.Nil {
			addRecipient(*t.AssigneeID)
			continue
		}
		if len(t.ExecutorRoles) > 0 {
			poolIDs, err := s.repo.EligibleUserIDsByPermissionAndRoles(
				ctx,
				[]string{"work-orders:execute", "api:POST:/api/v1/work-orders/:id/record-execution"},
				[]string(t.ExecutorRoles),
				nil,
			)
			if err == nil {
				for _, rid := range poolIDs {
					addRecipient(rid)
				}
			}
		}
	}
	if len(recipients) == 0 {
		return
	}
	items := make([]domain.Notification, 0, len(recipients))
	for _, rid := range recipients {
		if rid == actor && len(recipients) > 1 {
			continue
		}
		items = append(items, s.makeOrderNotification(
			rid,
			order,
			domain.NotificationEventExecutionAssigned,
			fmt.Sprintf("待执行工单 %s：%s", order.Number, order.Title),
			"您有已解锁的现场或变更子任务待处理。",
			true,
			nil,
		))
	}
	s.sendOrderNotifications(ctx, items)
}

func (s *workOrderService) notifyAssign(ctx context.Context, actor uuid.UUID, order *domain.MountOrder, assignedUserIDs []uuid.UUID) {
	if s.notifs == nil || order == nil || len(assignedUserIDs) == 0 || order.State != domain.MountExecuting {
		return
	}
	var items []domain.Notification
	for _, rid := range deduplicateUUIDs(assignedUserIDs) {
		if rid == actor {
			continue
		}
		items = append(items, s.makeOrderNotification(
			rid,
			order,
			domain.NotificationEventExecutionAssigned,
			fmt.Sprintf("指派给您的工单 %s：%s", order.Number, order.Title),
			"您已被指派负责该工单的执行任务。",
			true,
			nil,
		))
	}
	s.sendOrderNotifications(ctx, items)
}

func (s *workOrderService) notifyReject(ctx context.Context, actor uuid.UUID, order *domain.MountOrder, reason string) {
	if s.notifs == nil || order == nil {
		return
	}
	s.resolveOrderNotifications(ctx, order.ID)
	if order.CreatedBy != actor {
		s.sendOrderNotifications(ctx, []domain.Notification{
			s.makeOrderNotification(
				order.CreatedBy,
				order,
				domain.NotificationEventRejected,
				fmt.Sprintf("工单 %s 已被驳回", order.Number),
				strings.TrimSpace(reason),
				false,
				nil,
			),
		})
	}
}

func (s *workOrderService) notifySubmitAcceptance(ctx context.Context, actor uuid.UUID, order *domain.MountOrder) {
	if s.notifs == nil || order == nil {
		return
	}
	s.resolveOrderNotifications(ctx, order.ID, domain.NotificationEventExecutionAssigned, domain.NotificationEventReturned)
	if order.State == domain.MountCompleted {
		s.notifyAccept(ctx, actor, order)
		return
	}
	if order.State != domain.MountAcceptancePending {
		return
	}
	execActors, _ := s.repo.OrderExecutionActorIDs(ctx, order.ID)
	excludes := append([]uuid.UUID{actor}, execActors...)
	recipients, err := s.repo.EligibleUserIDsByPermissionAndRoles(
		ctx,
		[]string{"work-orders:accept", "api:POST:/api/v1/work-orders/:id/accept"},
		[]string(order.WorkflowSnapshot.Data().AcceptorRoles),
		deduplicateUUIDs(excludes),
	)
	if err != nil || len(recipients) == 0 {
		return
	}
	items := make([]domain.Notification, 0, len(recipients))
	for _, rid := range recipients {
		items = append(items, s.makeOrderNotification(
			rid,
			order,
			domain.NotificationEventAcceptanceRequired,
			fmt.Sprintf("待验收工单 %s：%s", order.Number, order.Title),
			"所有执行任务已登记完成，等待您进行验收归档。",
			true,
			nil,
		))
	}
	s.sendOrderNotifications(ctx, items)
}

func (s *workOrderService) notifyReturnExecution(ctx context.Context, actor uuid.UUID, order *domain.MountOrder, reason string) {
	if s.notifs == nil || order == nil {
		return
	}
	s.resolveOrderNotifications(ctx, order.ID, domain.NotificationEventAcceptanceRequired)
	var recipients []uuid.UUID
	for _, t := range order.Tasks {
		if t.State != domain.TaskCanceled && t.AssigneeID != nil && *t.AssigneeID != uuid.Nil {
			recipients = append(recipients, *t.AssigneeID)
		}
	}
	if order.CreatedBy != uuid.Nil {
		recipients = append(recipients, order.CreatedBy)
	}
	var items []domain.Notification
	for _, rid := range deduplicateUUIDs(recipients) {
		if rid == actor {
			continue
		}
		items = append(items, s.makeOrderNotification(
			rid,
			order,
			domain.NotificationEventReturned,
			fmt.Sprintf("工单 %s 已退回修改", order.Number),
			strings.TrimSpace(reason),
			true,
			nil,
		))
	}
	s.sendOrderNotifications(ctx, items)
}

func (s *workOrderService) notifyAccept(ctx context.Context, actor uuid.UUID, order *domain.MountOrder) {
	if s.notifs == nil || order == nil {
		return
	}
	s.resolveOrderNotifications(ctx, order.ID)
	if order.CreatedBy != actor {
		s.sendOrderNotifications(ctx, []domain.Notification{
			s.makeOrderNotification(
				order.CreatedBy,
				order,
				domain.NotificationEventCompleted,
				fmt.Sprintf("工单 %s 已验收归档", order.Number),
				fmt.Sprintf("工单「%s」已完成验收并应用全部资产台账变更。", order.Title),
				false,
				nil,
			),
		})
	}
}

func (s *workOrderService) notifyCancel(ctx context.Context, actor uuid.UUID, order *domain.MountOrder, reason string) {
	if s.notifs == nil || order == nil {
		return
	}
	s.resolveOrderNotifications(ctx, order.ID)
	if order.CreatedBy != actor {
		s.sendOrderNotifications(ctx, []domain.Notification{
			s.makeOrderNotification(
				order.CreatedBy,
				order,
				domain.NotificationEventCanceled,
				fmt.Sprintf("工单 %s 已撤销", order.Number),
				strings.TrimSpace(reason),
				false,
				nil,
			),
		})
	}
}

func (s *workOrderService) checkRenewalConflicts(ctx context.Context, orderID uuid.UUID, tasks []domain.WorkOrderTask) error {
	var ids []uuid.UUID
	for _, task := range tasks {
		if task.TaskType != domain.TaskDeviceWarranty || task.State == domain.TaskCanceled {
			continue
		}
		p, _, err := marshalTaskPayload[domain.WarrantyTaskPayload](task.Payload)
		if err != nil {
			return err
		}
		for _, item := range p.Items {
			ids = append(ids, item.DeviceID)
		}
	}
	if len(ids) == 0 {
		return nil
	}
	devices, err := s.repo.ConflictingRenewals(ctx, orderID, ids)
	if err != nil {
		return err
	}
	if len(devices) == 0 {
		return nil
	}
	issues := make([]domain.MountIssue, 0, len(devices))
	for _, d := range devices {
		issues = append(issues, domain.MountIssue{DeviceID: &d.ID, TaskType: domain.TaskDeviceWarranty, Field: "device_id", Code: "RENEWAL_IN_PROGRESS", Message: d.AssetCode + " 已有续保工单正在办理"})
	}
	return issueConflictError(issues)
}
