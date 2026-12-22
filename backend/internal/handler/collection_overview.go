package handler

import (
	"github.com/gofiber/fiber/v3"
	apperr "infranexus/internal/core/errors"
	"infranexus/internal/core/response"
	"infranexus/internal/domain"
)

func RegisterOverviewRoutes(r fiber.Router, svc domain.CollectionOverviewService, authz domain.AuthorizationService) {
	r.Get("/collection/overview", requireCollectionAssetRead(authz), func(c fiber.Ctx) error {
		var q domain.OverviewQuery
		if c.Bind().Query(&q) != nil {
			return apperr.ErrParamInvalid
		}
		data, err := svc.Overview(c.Context(), q)
		if err != nil {
			return err
		}
		return response.Success(c, data)
	})
}
