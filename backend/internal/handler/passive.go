package handler

import (
	"strconv"
	"time"

	"github.com/gofiber/fiber/v3"
	"github.com/google/uuid"
	apperr "infranexus/internal/core/errors"
	"infranexus/internal/core/response"
	"infranexus/internal/domain"
)

func RegisterPassive(r fiber.Router, s domain.PassiveService) {
	for _, proto := range []string{"snmp", "syslog"} {
		path := "/collection/" + proto
		parse := func(c fiber.Ctx, k string) (uuid.UUID, error) {
			if c.Query(k) == "" {
				return uuid.Nil, nil
			}
			id, err := uuid.Parse(c.Query(k))
			if err != nil || id == uuid.Nil {
				return uuid.Nil, apperr.ErrParamInvalid
			}
			return id, nil
		}
		r.Get(path+"/catalog", func(c fiber.Ctx) error {
			node, err := parse(c, "node")
			if err != nil {
				return err
			}
			version, err := strconv.ParseInt(c.Query("version", "0"), 10, 64)
			if err != nil {
				return apperr.ErrParamInvalid
			}
			data, err := s.Catalog(c.Context(), proto, node, version)
			if err != nil {
				return err
			}
			return response.Success(c, data)
		})
		r.Get(path+"/records", func(c fiber.Ctx) error {
			q := domain.PassiveQuery{Search: c.Query("search"), Protocol: proto, Status: c.Query("status"), Source: c.Query("source"), OID: c.Query("oid")}
			var err error
			if q.ID, err = parse(c, "id"); err != nil {
				return err
			}
			if q.Node, err = parse(c, "node"); err != nil {
				return err
			}
			if q.BeforeID, err = parse(c, "before_id"); err != nil {
				return err
			}
			if t := c.Query("before"); t != "" {
				if q.Before, err = time.Parse(time.RFC3339Nano, t); err != nil {
					return apperr.ErrParamInvalid
				}
			}
			data, err := s.Records(c.Context(), q)
			if err != nil {
				return err
			}
			return response.Success(c, data)
		})
		for _, op := range []string{"trial", "publish"} {
			r.Post(path+"/"+op, func(c fiber.Ctx) error {
				var e domain.PassiveEdit
				if len(c.Body()) > 2<<20 || c.Bind().JSON(&e) != nil || e.Policy.Protocol != proto {
					return apperr.ErrParamInvalid
				}
				if op == "trial" {
					data, err := s.Trial(c.Context(), e)
					if err != nil {
						return err
					}
					return response.Success(c, data)
				}
				actor, err := managedActor(c)
				if err != nil {
					return err
				}
				if err = s.Publish(c.Context(), actor, e); err != nil {
					return err
				}
				return response.Success(c, true)
			})
		}
	}
}
