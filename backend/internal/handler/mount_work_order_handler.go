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
			canChange := false
			if route.Method != "GET" || route.Operation == "parts" {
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
			if route.Operation == "parts" && !canChange {
				return coreerrors.ErrPermissionDenied
			}
			if route.Method == "GET" {
				return mountRead(c, svc, route.Operation, id)
			}
			actor, err := managedActor(c)
			if err != nil {
				return err
			}
			key := strings.TrimSpace(c.Get("Idempotency-Key"))
			if key == "" {
				return coreerrors.ErrParamInvalid.WithMessage("请提供 Idempotency-Key")
			}
			input := domain.MountChange{}
			if err = c.Bind().JSON(&input); err != nil {
				return coreerrors.ErrParamInvalid.WithMessage("请求 JSON 无效")
			}
			result, err := svc.Apply(c.Context(), domain.MountCommand{
				OrderID: id, ActorID: actor, Action: route.Operation, Key: key, CanChange: canChange, MountChange: input,
			})
			if err != nil {
				return workOrderError(err)
			}
			return response.Success(c, result)
		})
	}
}

func mountRead(c fiber.Ctx, svc domain.MountService, op string, id uuid.UUID) error {
	q, err := managedQuery(c)
	if err != nil {
		return err
	}
	ctx := c.Context()
	switch op {
	case "list":
		rows, total, err := svc.List(ctx, c.Query("state"), q)
		return mountPage(c, q, rows, total, err)
	case "detail":
		item, err := svc.Detail(ctx, id)
		return mountResult(c, item, err)
	case "devices":
		rows, total, err := svc.Devices(ctx, q)
		return mountPage(c, q, rows, total, err)
	case "parts":
		rows, total, err := svc.WorkParts(ctx, id, q)
		return mountPage(c, q, rows, total, err)
	case "racks":
		rows, total, err := svc.Racks(ctx, q)
		return mountPage(c, q, rows, total, err)
	case "units":
		units, err := svc.Units(ctx, id)
		return mountResult(c, units, err)
	case "subnets":
		rows, total, err := svc.Subnets(ctx, q)
		return mountPage(c, q, rows, total, err)
	case "preview":
		issues, err := svc.Preview(ctx, id)
		return mountResult(c, issues, err)
	case "history":
		rows, total, err := svc.History(ctx, id, q)
		return mountPage(c, q, rows, total, err)
	case "facts":
		rows, total, err := svc.Facts(ctx, id, q)
		return mountPage(c, q, rows, total, err)
	case "positions":
		rows, total, err := svc.Positions(ctx, id, q)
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
