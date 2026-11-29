package handler

import (
	"errors"
	"slices"
	"strings"

	"github.com/gofiber/fiber/v3"
	"github.com/google/uuid"
	"gorm.io/gorm"

	coreerrors "infranexus/internal/core/errors"
	"infranexus/internal/core/response"
	"infranexus/internal/domain"
)

func RegisterMountRoutes(router fiber.Router, svc domain.MountService, authz domain.AuthorizationService) {
	for _, route := range domain.MountRoutes() {
		router.Add([]string{route.Method}, route.Path, func(c fiber.Ctx) error {
			var id uuid.UUID
			if raw := c.Params("id"); raw != "" {
				parsed, err := uuid.Parse(raw)
				if err != nil || parsed == uuid.Nil {
					return coreerrors.ErrParamInvalid.WithMessage("资源 ID 无效")
				}
				id = parsed
			}
			var taskID uuid.UUID
			if raw := c.Params("taskID"); raw != "" {
				parsed, err := uuid.Parse(raw)
				if err != nil || parsed == uuid.Nil {
					return coreerrors.ErrParamInvalid.WithMessage("任务 ID 无效")
				}
				taskID = parsed
			}
			canChange := false
			canPlan := false
			canReviewStock := false
			canApprove := false
			canExecute := false
			canAccept := false
			var actorRoles []string
			var isAdmin bool
			var viewer domain.WorkOrderViewer
			needsViewer := route.Action == "list" || route.Action == "detail" || route.Action == "preview" || route.Action == "history" || route.Action == "facts"
			if route.Method != "GET" || route.Action == "parts" || needsViewer {
				p, err := currentPrincipal(c)
				if err != nil {
					return err
				}
				actorRoles = p.Roles
				codes, admin, err := authz.EffectivePermissions(c.Context(), p.Roles)
				if err != nil {
					return err
				}
				isAdmin = admin
				canChange = admin || slices.Contains(codes, "work-orders:change")
				canReviewStock = admin || slices.Contains(codes, "assets:components:count-review")
				canPlan = admin || slices.Contains(codes, "work-orders:plan")
				canApprove = admin || slices.Contains(codes, "work-orders:approve")
				canExecute = admin || slices.Contains(codes, "work-orders:execute")
				canAccept = admin || slices.Contains(codes, "work-orders:accept")
				if needsViewer {
					actor, err := managedActor(c)
					if err != nil {
						return err
					}
					viewer = domain.WorkOrderViewer{
						ActorID:    actor,
						ActorRoles: actorRoles,
						IsAdmin:    isAdmin,
						CanApprove: canApprove,
						CanExecute: canExecute,
						CanAccept:  canAccept,
					}
				}
			}
			if route.Action == "parts" && !canChange {
				return coreerrors.ErrPermissionDenied
			}
			if route.Method == "GET" {
				var scopeFilter domain.WorkOrderListFilter
				if route.Action == "list" {
					scopeFilter = domain.WorkOrderListFilter{
						State:      strings.TrimSpace(c.Query("state")),
						TaskType:   strings.TrimSpace(c.Query("task_type")),
						Scope:      strings.TrimSpace(c.Query("scope")),
						ActorID:    viewer.ActorID,
						ActorRoles: viewer.ActorRoles,
						IsAdmin:    viewer.IsAdmin,
						CanApprove: viewer.CanApprove,
						CanExecute: viewer.CanExecute,
						CanAccept:  viewer.CanAccept,
					}
				}
				return mountRead(c, svc, route.Action, id, scopeFilter, viewer)
			}
			actor, err := managedActor(c)
			if err != nil {
				return err
			}
			key := strings.TrimSpace(c.Get("Idempotency-Key"))
			if key == "" {
				return coreerrors.ErrParamInvalid.WithMessage("请提供 Idempotency-Key")
			}
			switch route.Action {
			case "workflow-create":
				var wfCmd domain.WorkflowTemplateCommand
				if len(c.Body()) > 0 {
					if err = c.Bind().JSON(&wfCmd); err != nil {
						return coreerrors.ErrParamInvalid.WithMessage("请求 JSON 无效")
					}
				}
				out, err := svc.CreateWorkflowTemplate(c.Context(), actor, key, wfCmd)
				return mountResult(c, out, err)
			case "workflow-update":
				var wfCmd domain.WorkflowTemplateCommand
				if len(c.Body()) > 0 {
					if err = c.Bind().JSON(&wfCmd); err != nil {
						return coreerrors.ErrParamInvalid.WithMessage("请求 JSON 无效")
					}
				}
				out, err := svc.UpdateWorkflowTemplate(c.Context(), actor, id, key, wfCmd)
				return mountResult(c, out, err)
			case "workflow-status":
				var statusCmd domain.WorkflowTemplateStatusCommand
				if len(c.Body()) > 0 {
					if err = c.Bind().JSON(&statusCmd); err != nil {
						return coreerrors.ErrParamInvalid.WithMessage("请求 JSON 无效")
					}
				}
				out, err := svc.SetWorkflowTemplateStatus(c.Context(), actor, id, key, statusCmd)
				return mountResult(c, out, err)
			case "workflow-delete":
				if err := svc.DeleteWorkflowTemplate(c.Context(), actor, id, key); err != nil {
					return workOrderError(err)
				}
				return response.Success(c, map[string]bool{"deleted": true})
			}
			cmd := domain.WorkOrderCommand{}
			if len(c.Body()) > 0 {
				if err = c.Bind().JSON(&cmd); err != nil {
					return coreerrors.ErrParamInvalid.WithMessage("请求 JSON 无效")
				}
			}
			cmd.CanChange = canChange
			cmd.CanPlan = canPlan
			cmd.CanReviewStock = canReviewStock
			cmd.CanApprove = canApprove
			cmd.CanExecute = canExecute
			cmd.CanAccept = canAccept
			cmd.ActorRoles = actorRoles
			cmd.IsAdmin = isAdmin
			result, err := mountWrite(c, svc, route.Action, actor, id, taskID, key, cmd)
			if err != nil {
				return workOrderError(err)
			}
			return response.Success(c, result)
		})
	}
}

func mountWrite(c fiber.Ctx, svc domain.MountService, action string, actor, id, taskID uuid.UUID, key string, cmd domain.WorkOrderCommand) (*domain.MountOrder, error) {
	ctx := c.Context()
	switch action {
	case "create":
		return svc.Create(ctx, actor, key, cmd)
	case "update":
		return svc.Update(ctx, actor, id, key, cmd)
	case "submit":
		return svc.Submit(ctx, actor, id, key, cmd)
	case "withdraw":
		return svc.Withdraw(ctx, actor, id, key, cmd)
	case "approve":
		return svc.Approve(ctx, actor, id, key, cmd)
	case "reject":
		return svc.Reject(ctx, actor, id, key, cmd)
	case "renew":
		return svc.Renew(ctx, actor, id, key, cmd)
	case "assign":
		return svc.Assign(ctx, actor, id, key, cmd)
	case "start":
		return svc.Start(ctx, actor, id, key, cmd)
	case "claim-task":
		return svc.ClaimTask(ctx, actor, id, taskID, key, cmd)
	case "record":
		return svc.RecordExecution(ctx, actor, id, key, cmd)
	case "cancel-task":
		return svc.CancelTask(ctx, actor, id, taskID, key, cmd)
	case "submit-acceptance":
		return svc.SubmitAcceptance(ctx, actor, id, key, cmd)
	case "return":
		return svc.ReturnExecution(ctx, actor, id, key, cmd)
	case "accept":
		return svc.Accept(ctx, actor, id, key, cmd)
	case "cancel":
		return svc.Cancel(ctx, actor, id, key, cmd)
	default:
		return nil, fiber.ErrNotFound
	}
}

func mountRead(c fiber.Ctx, svc domain.MountService, action string, id uuid.UUID, listFilter domain.WorkOrderListFilter, viewer domain.WorkOrderViewer) error {
	q, err := managedQuery(c)
	if err != nil {
		return err
	}
	ctx := c.Context()
	switch action {
	case "task-types":
		return mountResult(c, svc.TaskTypes(ctx), nil)
	case "workflows":
		rows, err := svc.Workflows(ctx)
		return mountResult(c, rows, err)
	case "workflow-list":
		includeDisabled := strings.EqualFold(strings.TrimSpace(c.Query("include_disabled")), "true")
		rows, total, err := svc.ListWorkflowTemplates(ctx, q, includeDisabled)
		return mountPage(c, q, rows, total, err)
	case "workflow-detail":
		item, err := svc.GetWorkflowTemplate(ctx, id)
		return mountResult(c, item, err)
	case "list":
		rows, total, err := svc.List(ctx, q, listFilter)
		return mountPage(c, q, rows, total, err)
	case "executors":
		var roles []string
		for _, raw := range strings.Split(c.Query("roles"), ",") {
			if trimmed := strings.TrimSpace(raw); trimmed != "" {
				roles = append(roles, trimmed)
			}
		}
		rows, total, err := svc.Executors(ctx, q, roles)
		return mountPage(c, q, rows, total, err)
	case "detail":
		item, err := svc.Detail(ctx, id, viewer)
		return mountResult(c, item, err)
	case "devices":
		devFilter := domain.WorkDeviceFilter{
			TaskType: strings.TrimSpace(c.Query("task_type")),
		}
		if raw := strings.TrimSpace(c.Query("rack_id")); raw != "" {
			parsed, err := uuid.Parse(raw)
			if err != nil || parsed == uuid.Nil {
				return coreerrors.ErrParamInvalid.WithMessage("机柜 ID 无效")
			}
			devFilter.RackID = &parsed
		}
		if raw := strings.TrimSpace(c.Query("warehouse_id")); raw != "" {
			parsed, err := uuid.Parse(raw)
			if err != nil || parsed == uuid.Nil {
				return coreerrors.ErrParamInvalid.WithMessage("库房 ID 无效")
			}
			devFilter.WarehouseID = &parsed
		}
		if raw := strings.TrimSpace(c.Query("security_zone_id")); raw != "" {
			parsed, err := uuid.Parse(raw)
			if err != nil || parsed == uuid.Nil {
				return coreerrors.ErrParamInvalid.WithMessage("安全域 ID 无效")
			}
			devFilter.SecurityZoneID = &parsed
		}
		rows, total, err := svc.Devices(ctx, q, devFilter)
		return mountPage(c, q, rows, total, err)
	case "parts":
		if id != uuid.Nil && strings.TrimSpace(c.Query("mode")) == "catalog" {
			catalog, err := svc.WorkPartCatalog(ctx, id)
			return mountResult(c, catalog, err)
		}
		var devID *uuid.UUID
		if id != uuid.Nil {
			devID = &id
		}
		rows, total, err := svc.WorkParts(ctx, q, devID)
		return mountPage(c, q, rows, total, err)
	case "racks":
		rackFilter := domain.WorkRackFilter{
			Level: strings.TrimSpace(c.Query("level")),
		}
		switch rackFilter.Level {
		case "", "rack", "datacenter", "building", "room":
		default:
			return coreerrors.ErrParamInvalid.WithMessage("无效的位置层级参数")
		}
		if raw := strings.TrimSpace(c.Query("parent_id")); raw != "" {
			parsed, err := uuid.Parse(raw)
			if err != nil || parsed == uuid.Nil {
				return coreerrors.ErrParamInvalid.WithMessage("上级节点 ID 无效")
			}
			rackFilter.ParentID = &parsed
		}
		if raw := strings.TrimSpace(c.Query("room_id")); raw != "" {
			parsed, err := uuid.Parse(raw)
			if err != nil || parsed == uuid.Nil {
				return coreerrors.ErrParamInvalid.WithMessage("机房 ID 无效")
			}
			rackFilter.RoomID = &parsed
		}
		if raw := strings.TrimSpace(c.Query("rack_id")); raw != "" {
			parsed, err := uuid.Parse(raw)
			if err != nil || parsed == uuid.Nil {
				return coreerrors.ErrParamInvalid.WithMessage("机柜 ID 无效")
			}
			rackFilter.RackID = &parsed
		}
		rows, total, err := svc.Racks(ctx, q, rackFilter)
		return mountPage(c, q, rows, total, err)
	case "units":
		units, err := svc.RackUnits(ctx, id)
		return mountResult(c, units, err)
	case "subnets":
		var zoneID *uuid.UUID
		if raw := strings.TrimSpace(c.Query("security_zone_id")); raw != "" {
			parsed, err := uuid.Parse(raw)
			if err != nil || parsed == uuid.Nil {
				return coreerrors.ErrParamInvalid.WithMessage("安全域 ID 无效")
			}
			zoneID = &parsed
		}
		rows, total, err := svc.Subnets(ctx, q, zoneID, strings.TrimSpace(c.Query("usage_type")))
		return mountPage(c, q, rows, total, err)
	case "preview":
		preview, err := svc.Preview(ctx, id, viewer)
		return mountResult(c, preview, err)
	case "history":
		rows, total, err := svc.History(ctx, id, q, viewer)
		return mountPage(c, q, rows, total, err)
	case "facts":
		rows, total, err := svc.ExecutionFacts(ctx, id, q, viewer)
		return mountPage(c, q, rows, total, err)
	case "positions":
		rows, total, err := svc.PositionHistory(ctx, id, q)
		return mountPage(c, q, rows, total, err)
	case "ip-history":
		rows, total, err := svc.IPHistory(ctx, id, q)
		return mountPage(c, q, rows, total, err)
	default:
		return fiber.ErrNotFound
	}
}

func workOrderError(err error) error {
	if errors.Is(err, gorm.ErrRecordNotFound) {
		err = domain.ErrManagedNotFound
	}
	return managedError(receivingError(err))
}

func mountResult[T any](c fiber.Ctx, out T, err error) error {
	if err != nil {
		return workOrderError(err)
	}
	return response.Success(c, out)
}

func mountPage[T any](c fiber.Ctx, q domain.ManagedQuery, rows []T, total int64, err error) error {
	if err != nil {
		return workOrderError(err)
	}
	return response.Page(c, rows, total, q.Page, q.PageSize)
}
