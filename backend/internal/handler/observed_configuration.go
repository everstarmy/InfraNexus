package handler

import (
	"github.com/gofiber/fiber/v3"
	apperr "infranexus/internal/core/errors"
	"infranexus/internal/core/response"
	"infranexus/internal/domain"
	"strconv"
	"time"
)

func RegisterConfigHistoryRoutes(r fiber.Router, svc domain.ConfigHistoryService, authz domain.AuthorizationService) {
	r.Get("/collection/config-history/:id", requireCollectionAssetRead(authz), func(c fiber.Ctx) error {
		id, err := parseIDParam(c)
		if err != nil {
			return err
		}
		q := domain.ConfigHistoryQuery{DeviceID: id}
		if v := c.Query("at"); v != "" {
			q.At, err = time.Parse(time.RFC3339Nano, v)
			if err != nil {
				return apperr.ErrParamInvalid
			}
		}
		q.Version, err = strconv.ParseInt(c.Query("version", "0"), 10, 64)
		if err != nil {
			return apperr.ErrParamInvalid
		}
		q.Before, err = strconv.ParseInt(c.Query("before", "0"), 10, 64)
		if err != nil {
			return apperr.ErrParamInvalid
		}
		rows, err := svc.Revisions(c.Context(), q)
		if err != nil {
			return err
		}
		return response.Success(c, rows)
	})
}
