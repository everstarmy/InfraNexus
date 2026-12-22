package handler

import (
	"bufio"
	"context"
	"encoding/json"
	"strings"
	"time"

	"github.com/gofiber/fiber/v3"
	"github.com/google/uuid"
	"github.com/valyala/fasthttp"

	apperr "infranexus/internal/core/errors"
	"infranexus/internal/core/requestmeta"
	"infranexus/internal/core/response"
	"infranexus/internal/domain"
)

func RegisterPollRoutes(router fiber.Router, svc domain.PollService, authz domain.AuthorizationService, life context.Context) {
	group := router.Group("/collection")
	group.Get("/policies", func(c fiber.Ctx) error {
		rows, err := svc.Policies(c.Context())
		if err != nil {
			return err
		}
		return response.Success(c, rows)
	})
	group.Put("/policies", func(c fiber.Ctx) error {
		actor, err := managedActor(c)
		if err != nil {
			return err
		}
		var p domain.PollPolicy
		if c.Bind().JSON(&p) != nil {
			return apperr.ErrParamInvalid
		}
		if err := svc.SetPolicy(c.Context(), actor, p); err != nil {
			return err
		}
		return response.Success(c, true)
	})
	group.Post("/test", requireCollectionAssetRead(authz), func(c fiber.Ctx) error {
		var req struct {
			DeviceID uuid.UUID `json:"device_id"`
			Version  int64     `json:"version"`
		}
		if c.Bind().JSON(&req) != nil {
			return apperr.ErrParamInvalid
		}
		report, err := svc.TestConnection(c.Context(), req.DeviceID, req.Version)
		if err != nil {
			return err
		}
		return response.Success(c, report)
	})
	group.Post("/tasks", requireCollectionAssetRead(authz), func(c fiber.Ctx) error {
		actor, err := managedActor(c)
		if err != nil {
			return err
		}
		var input struct {
			DeviceID   uuid.UUID         `json:"device_id"`
			Version    int64             `json:"version"`
			Capability domain.Capability `json:"capability"`
		}
		if c.Bind().JSON(&input) != nil {
			return apperr.ErrParamInvalid
		}
		row, err := svc.Immediate(c.Context(), actor, input.DeviceID, input.Capability, input.Version)
		if err != nil {
			return err
		}
		return response.Success(c, row)
	})
	group.Get("/tasks/:id", func(c fiber.Ctx) error {
		actor, err := managedActor(c)
		if err != nil {
			return err
		}
		id, err := parseIDParam(c)
		if err != nil {
			return err
		}
		row, err := svc.Task(c.Context(), actor, id)
		if err != nil {
			return err
		}
		c.Set("Cache-Control", "no-store")
		if !strings.Contains(c.Get("Accept"), "text/event-stream") {
			return response.Success(c, row)
		}
		return streamPoll(c, life, svc, actor, row)
	})
}

// Short streams reauthorize on reconnect. Always send the current durable
// snapshot first, including a final state missed while disconnected.
func streamPoll(c fiber.Ctx, life context.Context, svc domain.PollService, actor uuid.UUID, r domain.PollRecord) error {
	c.Set("Content-Type", "text/event-stream")
	c.Set("X-Accel-Buffering", "no")
	ctx, cancel := context.WithTimeout(requestmeta.WithRequestID(life, requestmeta.RequestID(c.Context())), 12*time.Second)
	body := fasthttp.NewStreamReader(func(w *bufio.Writer) {
		defer cancel()
		tick := time.NewTicker(time.Second)
		defer tick.Stop()
		for {
			data, err := json.Marshal(r)
			if err != nil || writeSSE(w, r.ID.String()+"-"+r.State, "collection.task", data) != nil || w.Flush() != nil {
				return
			}
			if r.State != "queued" && r.State != "running" {
				return
			}
			select {
			case <-ctx.Done():
				return
			case <-tick.C:
			}
			r, err = svc.Task(ctx, actor, r.ID)
			if err != nil {
				return
			}
		}
	})
	stream := &sseResponseStream{ReadCloser: body, cancel: cancel}
	if err := c.SendStream(stream); err != nil {
		_ = stream.Close()
		return err
	}
	return nil
}
