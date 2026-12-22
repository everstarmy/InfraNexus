package handler

import (
	"strconv"

	"github.com/gofiber/fiber/v3"

	apperr "infranexus/internal/core/errors"
	"infranexus/internal/core/response"
	"infranexus/internal/domain"
)

func RegisterForward(r fiber.Router, s domain.ForwardService) {
	const path = "/collection/forward"
	r.Get(path, func(c fiber.Ctx) error {
		offset, err := strconv.Atoi(c.Query("offset", "0"))
		if err != nil {
			return apperr.ErrParamInvalid
		}
		p, err := s.List(c.Context(), offset)
		if err != nil {
			return err
		}
		return response.Success(c, p)
	})
	r.Post(path, func(c fiber.Ctx) error {
		actor, err := managedActor(c)
		if err != nil {
			return err
		}
		var in domain.ForwardCommand
		if c.Bind().JSON(&in) != nil {
			return apperr.ErrParamInvalid
		}
		if err = s.Act(c.Context(), actor, in); err != nil {
			return err
		}
		return response.Success(c, true)
	})
}
