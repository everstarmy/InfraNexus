package handler

import (
	"strconv"

	"github.com/gofiber/fiber/v3"
	"github.com/google/uuid"

	apperr "infranexus/internal/core/errors"
	"infranexus/internal/core/response"
	"infranexus/internal/domain"
)

func RegisterIncidents(r fiber.Router, s domain.IncidentService) {
	const path = "/collection/incidents"
	r.Get(path, func(c fiber.Ctx) error {
		q := domain.IncidentQuery{Scope: c.Query("scope"), History: c.Query("history") == "true"}
		var err error
		for k, target := range map[string]*uuid.UUID{"id": &q.ID, "device": &q.Device} {
			if v := c.Query(k); v != "" {
				if *target, err = uuid.Parse(v); err != nil || *target == uuid.Nil {
					return apperr.ErrParamInvalid
				}
			}
		}
		if q.Offset, err = strconv.Atoi(c.Query("offset", "0")); err != nil {
			return apperr.ErrParamInvalid
		}
		page, err := s.Query(c.Context(), q)
		if err != nil {
			return err
		}
		return response.Success(c, page)
	})
	r.Post(path+"/:id/actions", func(c fiber.Ctx) error {
		actor, err := managedActor(c)
		if err != nil {
			return err
		}
		var in domain.IncidentAction
		id, err := uuid.Parse(c.Params("id"))
		if err != nil || c.Bind().JSON(&in) != nil {
			return apperr.ErrParamInvalid
		}
		if err = s.Act(c.Context(), id, actor, in); err != nil {
			return err
		}
		return response.Success(c, true)
	})
}
