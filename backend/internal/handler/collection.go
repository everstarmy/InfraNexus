package handler

import (
	"slices"

	"github.com/gofiber/fiber/v3"
	"github.com/google/uuid"

	apperr "infranexus/internal/core/errors"
	"infranexus/internal/core/response"
	"infranexus/internal/domain"
)

type collectionCredentialRequest struct {
	Name     string `json:"name"`
	Kind     string `json:"kind"`
	Username string `json:"username"`
	Secret   string `json:"secret"`
	Version  int64  `json:"version"`
}

func RegisterCollectionRoutes(router fiber.Router, control domain.CollectionControlService, credentials domain.CollectionCredentialService, authz domain.AuthorizationService, polls domain.PollService) {
	group := router.Group("/collection")
	group.Get("/credentials", func(c fiber.Ctx) error {
		rows, err := credentials.List(c.Context())
		if err != nil {
			return err
		}
		return response.Success(c, rows)
	})
	group.Post("/credentials", func(c fiber.Ctx) error {
		actor, err := managedActor(c)
		if err != nil {
			return err
		}
		var req collectionCredentialRequest
		if err = c.Bind().JSON(&req); err != nil {
			return apperr.ErrParamInvalid
		}
		row, err := credentials.Create(c.Context(), actor, req.Name, req.Kind, domain.AccessSecret{Username: req.Username, Value: req.Secret})
		if err != nil {
			return err
		}
		return response.Success(c, row)
	})
	for _, op := range []string{"rotate", "revoke"} {
		group.Post("/credentials/:id/"+op, func(c fiber.Ctx) error {
			actor, err := managedActor(c)
			if err != nil {
				return err
			}
			id, err := parseIDParam(c)
			if err != nil {
				return err
			}
			var req collectionCredentialRequest
			if err = c.Bind().JSON(&req); err != nil {
				return apperr.ErrParamInvalid
			}
			var row domain.CollectionCredential
			if op == "rotate" {
				row, err = credentials.Rotate(c.Context(), actor, id, req.Version, domain.AccessSecret{Username: req.Username, Value: req.Secret})
			} else {
				row, err = credentials.Revoke(c.Context(), actor, id, req.Version)
			}
			if err != nil {
				return err
			}
			return response.Success(c, row)
		})
	}
	group.Get("/catalog", func(c fiber.Ctx) error {
		catalog, err := control.Catalog(c.Context())
		if err != nil {
			return err
		}
		return response.Success(c, catalog)
	})
	group.Put("/model", func(c fiber.Ctx) error {
		actor, err := managedActor(c)
		if err != nil {
			return err
		}
		var req domain.ModelBinding
		if err = c.Bind().JSON(&req); err != nil {
			return apperr.ErrParamInvalid
		}
		if err = control.BindModel(c.Context(), actor, req); err != nil {
			return err
		}
		req.Version++
		return response.Success(c, req)
	})
	devices := group.Group("/devices", requireCollectionAssetRead(authz))
	devices.Post("/query", func(c fiber.Ctx) error {
		var req struct {
			IDs []uuid.UUID `json:"ids"`
		}
		if err := c.Bind().JSON(&req); err != nil {
			return apperr.ErrParamInvalid
		}
		rows, err := control.Devices(c.Context(), req.IDs)
		if err != nil {
			return err
		}
		if err := polls.Available(c.Context(), rows); err != nil {
			return err
		}
		return response.Success(c, rows)
	})
	for _, op := range []string{"preview", "apply"} {
		devices.Post("/"+op, func(c fiber.Ctx) error {
			actor, err := managedActor(c)
			if err != nil {
				return err
			}
			var req domain.CollectionBatch
			if err = c.Bind().JSON(&req); err != nil {
				return apperr.ErrParamInvalid
			}
			plan, err := control.Configure(c.Context(), actor, req, op == "apply")
			if err != nil {
				return err
			}
			return response.Success(c, plan)
		})
	}
}

func requireCollectionAssetRead(authz domain.AuthorizationService) fiber.Handler {
	return func(c fiber.Ctx) error {
		p, err := currentPrincipal(c)
		if err != nil {
			return err
		}
		codes, admin, err := authz.EffectivePermissions(c.Context(), p.Roles)
		if err != nil {
			return err
		}
		if !admin && !slices.Contains(codes, domain.APIPermissionCode("GET", "/api/v1/assets/devices")) {
			return apperr.ErrPermissionDenied
		}
		return c.Next()
	}
}
