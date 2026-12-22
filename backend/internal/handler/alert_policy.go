package handler

import (
	"github.com/gofiber/fiber/v3"

	apperr "infranexus/internal/core/errors"
	"infranexus/internal/core/response"
	"infranexus/internal/domain"
)

func RegisterAlertPolicy(r fiber.Router, s domain.AlertPolicyService) {
	const path = "/collection/alert-policy"
	r.Get(path, func(c fiber.Ctx) error {
		p, err := s.Read(c.Context())
		if err != nil {
			return err
		}
		return response.Success(c, p)
	})
	r.Put(path, func(c fiber.Ctx) error {
		actor, err := managedActor(c)
		if err != nil {
			return err
		}
		var p domain.AlertPolicy
		if c.Bind().JSON(&p) != nil {
			return apperr.ErrParamInvalid
		}
		if err = s.Publish(c.Context(), actor, p); err != nil {
			return err
		}
		return response.Success(c, p.Revision+1)
	})
}
