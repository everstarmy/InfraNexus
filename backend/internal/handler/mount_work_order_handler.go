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
			if route.Method != "GET" || route.Action == "parts" {
				p, err := currentPrincipal(c)
				if err != nil {
					return err
				}
				codes, admin, err := authz.EffectivePermissions(c.Context(), p.Roles)
				if err != nil {
					return err
				}
				canChange = admin || slices.Contains(codes, "work-orders:change")
			}
			if route.Action == "parts" && !canChange {
				return coreerrors.ErrPermissionDenied
			}
			if route.Method == "GET" {
				return mountRead(c, svc, route.Action, id)
			}
			actor, err := managedActor(c)
			if err != nil {
				return err
			}
			key := strings.TrimSpace(c.Get("Idempotency-Key"))
			if key == "" {
				return coreerrors.ErrParamInvalid.WithMessage("请提供 Idempotency-Key")
			}
			cmd := domain.WorkOrderCommand{}
			if len(c.Body()) > 0 {
				if err = c.Bind().JSON(&cmd); err != nil {
					return coreerrors.ErrParamInvalid.WithMessage("请求 JSON 无效")
				}
			}
			cmd.CanChange = canChange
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
	case "start":
		return svc.Start(ctx, actor, id, key, cmd)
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

func mountRead(c fiber.Ctx, svc domain.MountService, action string, id uuid.UUID) error {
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
	case "list":
		rows, total, err := svc.List(ctx, q, strings.TrimSpace(c.Query("state")), strings.TrimSpace(c.Query("task_type")))
		return mountPage(c, q, rows, total, err)
	case "detail":
		item, err := svc.Detail(ctx, id)
		return mountResult(c, item, err)
	case "devices":
		rows, total, err := svc.Devices(ctx, q, strings.TrimSpace(c.Query("task_type")))
		return mountPage(c, q, rows, total, err)
	case "parts":
		var devID *uuid.UUID
		if id != uuid.Nil {
			devID = &id
		}
		rows, total, err := svc.WorkParts(ctx, q, devID)
		return mountPage(c, q, rows, total, err)
	case "racks":
		rows, total, err := svc.Racks(ctx, q)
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
		preview, err := svc.Preview(ctx, id)
		return mountResult(c, preview, err)
	case "history":
		rows, total, err := svc.History(ctx, id, q)
		return mountPage(c, q, rows, total, err)
	case "facts":
		rows, total, err := svc.ExecutionFacts(ctx, id, q)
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
