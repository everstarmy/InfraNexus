package handler

import (
	"github.com/gofiber/fiber/v3"
	apperr "infranexus/internal/core/errors"
	"infranexus/internal/core/response"
	"infranexus/internal/domain"
	"strconv"
)

func RegisterOperations(r fiber.Router, s domain.OpsService) {
	const path = "/collection/operations"
	r.Get(path, func(c fiber.Ctx) error {
		off, err := strconv.Atoi(c.Query("offset", "0"))
		if err != nil {
			return apperr.ErrParamInvalid
		}
		p, err := s.List(c.Context(), off)
		if err != nil {
			return err
		}
		return response.Success(c, p)
	})
	for _, suffix := range []string{"", "/releases"} {
		r.Post(path+suffix, func(c fiber.Ctx) error {
			actor, err := managedActor(c)
			if err != nil {
				return err
			}
			var in domain.OpsInput
			if c.Bind().JSON(&in) != nil || (suffix != "") != (in.Action == "upload") {
				return apperr.ErrParamInvalid
			}
			if err = s.Act(c.Context(), actor, in); err != nil {
				return err
			}
			return response.Success(c, true)
		})
	}
}
