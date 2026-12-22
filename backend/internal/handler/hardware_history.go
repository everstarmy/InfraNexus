package handler

import (
	"strconv"
	"time"

	"github.com/gofiber/fiber/v3"
	apperr "infranexus/internal/core/errors"
	"infranexus/internal/core/response"
	"infranexus/internal/domain"
)

func RegisterHardwareRoutes(r fiber.Router, svc domain.HardwareHistoryService, authz domain.AuthorizationService) {
	const path = "/collection/hardware-history/:id"
	r.Get(path, requireCollectionAssetRead(authz), func(c fiber.Ctx) error {
		id, err := parseIDParam(c)
		if err != nil {
			return err
		}
		var at time.Time
		if v := c.Query("at"); v != "" {
			at, err = time.Parse(time.RFC3339Nano, v)
			if err != nil {
				return apperr.ErrParamInvalid
			}
		}
		version, err := strconv.ParseInt(c.Query("version", "0"), 10, 64)
		if err != nil {
			return apperr.ErrParamInvalid
		}
		out, err := svc.History(c.Context(), id, at, version)
		if err != nil {
			return err
		}
		return response.Success(c, out)
	})
	r.Post(path+"/review", requireCollectionAssetRead(authz), func(c fiber.Ctx) error {
		p, err := currentPrincipal(c)
		if err != nil {
			return err
		}
		id, err := parseIDParam(c)
		if err != nil {
			return err
		}
		var in domain.HardwareReview
		if err = c.Bind().JSON(&in); err != nil {
			return apperr.ErrParamInvalid
		}
		if err = svc.Review(c.Context(), id, p.UserID, in); err != nil {
			return err
		}
		return response.Success(c, true)
	})
}
