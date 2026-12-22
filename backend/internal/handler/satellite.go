package handler

import (
	"github.com/gofiber/fiber/v3"
	apperr "infranexus/internal/core/errors"
	"infranexus/internal/core/response"
	"infranexus/internal/domain"
)

func RegisterSatelliteRoutes(r fiber.Router, trust func() domain.SatelliteTrust) {
	const path = "/collection/satellites"
	r.Get(path, func(c fiber.Ctx) error {
		svc := trust()
		if svc == nil {
			return response.Success(c, []domain.SatelliteNode{})
		}
		rows, err := svc.Nodes(c.Context())
		if err != nil {
			return err
		}
		return response.Success(c, rows)
	})
	for _, action := range []string{"approve", "reject", "revoke"} {
		r.Post(path+"/:id/"+action, func(c fiber.Ctx) error {
			svc := trust()
			if svc == nil {
				return apperr.ErrResourceConflict
			}
			actor, err := managedActor(c)
			if err != nil {
				return err
			}
			id, err := parseIDParam(c)
			if err != nil {
				return err
			}
			var q struct {
				LeaseHours  int      `json:"lease_hours"`
				Name        string   `json:"name"`
				Group       string   `json:"group"`
				PairingCode string   `json:"pairing_code"`
				Networks    []string `json:"networks"`
				Generation  int64    `json:"generation"`
			}
			if action != "reject" && c.Bind().JSON(&q) != nil {
				return apperr.ErrParamInvalid
			}
			switch action {
			case "approve":
				_, err = svc.Approve(c.Context(), domain.SatelliteApproval{LeaseHours: q.LeaseHours, ActorID: actor, RequestID: id, Name: q.Name, Group: q.Group, Networks: q.Networks, PairingCode: q.PairingCode})
			case "reject":
				err = svc.Reject(c.Context(), actor, id)
			case "revoke":
				err = svc.Revoke(c.Context(), actor, id, q.Generation)
			}
			if err != nil {
				return err
			}
			return response.Success(c, true)
		})
	}
}
