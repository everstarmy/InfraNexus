package handler

import (
	"time"

	"github.com/gofiber/fiber/v3"
	apperr "infranexus/internal/core/errors"
	"infranexus/internal/core/response"
	"infranexus/internal/domain"
)

func RegisterMetricRoutes(r fiber.Router, svc domain.MetricService, authz domain.AuthorizationService) {
	r.Get("/collection/metrics/:id", requireCollectionAssetRead(authz), func(c fiber.Ctx) error {
		id, err := parseIDParam(c)
		if err != nil {
			return err
		}
		from, err := time.Parse(time.RFC3339Nano, c.Query("from"))
		if err != nil {
			return apperr.ErrParamInvalid
		}
		to, err := time.Parse(time.RFC3339Nano, c.Query("to"))
		if err != nil {
			return apperr.ErrParamInvalid
		}
		series, err := svc.Series(c.Context(), domain.MetricQuery{DeviceID: id, Subject: c.Query("subject"), Key: c.Query("key"), From: from, To: to, Tier: c.Query("tier", "auto")})
		if err != nil {
			return err
		}
		return response.Success(c, series)
	})
}
