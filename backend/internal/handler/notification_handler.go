package handler

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/gofiber/fiber/v3"
	"github.com/google/uuid"
	"github.com/valyala/fasthttp"

	coreerrors "infranexus/internal/core/errors"
	"infranexus/internal/core/requestmeta"
	"infranexus/internal/core/response"
	"infranexus/internal/domain"
)

type NotificationHandler struct {
	svc    domain.NotificationService
	logger *slog.Logger
	life   context.Context
}

func NewNotificationHandler(svc domain.NotificationService, logger *slog.Logger, lifecycle context.Context) *NotificationHandler {
	if logger == nil {
		logger = slog.Default()
	}
	if lifecycle == nil {
		lifecycle = context.Background()
	}
	return &NotificationHandler{svc: svc, logger: logger, life: lifecycle}
}

func (h *NotificationHandler) List(c fiber.Ctx) error {
	actor, err := managedActor(c)
	if err != nil {
		return err
	}
	q, err := managedQuery(c)
	if err != nil {
		return err
	}
	unreadOnly := strings.EqualFold(strings.TrimSpace(c.Query("unread_only")), "true")
	res, err := h.svc.List(c.Context(), actor, q, unreadOnly)
	if err != nil {
		return managedError(err)
	}
	return response.Success(c, res)
}

func (h *NotificationHandler) MarkRead(c fiber.Ctx) error {
	actor, err := managedActor(c)
	if err != nil {
		return err
	}
	id, err := uuid.Parse(c.Params("id"))
	if err != nil || id == uuid.Nil {
		return coreerrors.ErrParamInvalid.WithMessage("通知 ID 无效")
	}
	if err := h.svc.MarkRead(c.Context(), actor, id); err != nil {
		return managedError(err)
	}
	return response.Success(c, map[string]bool{"read": true})
}

func (h *NotificationHandler) MarkAllRead(c fiber.Ctx) error {
	actor, err := managedActor(c)
	if err != nil {
		return err
	}
	if err := h.svc.MarkAllRead(c.Context(), actor); err != nil {
		return managedError(err)
	}
	return response.Success(c, map[string]bool{"read_all": true})
}

func (h *NotificationHandler) Stream(c fiber.Ctx) error {
	actor, err := managedActor(c)
	if err != nil {
		return err
	}
	if h.svc == nil {
		return fiber.NewError(fiber.StatusServiceUnavailable, "notification stream is unavailable")
	}
	requestID := strings.Clone(requestmeta.RequestID(c.Context()))
	logger := h.logger.With("component", "notification_sse", "user_id", actor)

	c.Set("Content-Type", "text/event-stream")
	c.Set("Cache-Control", "no-cache, no-transform")
	c.Set("Connection", "keep-alive")
	c.Set("X-Accel-Buffering", "no")
	c.Set("Transfer-Encoding", "chunked")

	connection := c.RequestCtx().Conn()
	streamCtx, cancelStream := context.WithTimeout(requestmeta.WithRequestID(h.life, requestID), SSEConnectionMaxLifetime)
	stopClose := context.AfterFunc(streamCtx, func() {
		if connection != nil {
			_ = connection.Close()
		}
	})
	ch, unsubscribe := h.svc.Subscribe(actor)
	body := fasthttp.NewStreamReader(func(w *bufio.Writer) {
		defer unsubscribe()
		defer cancelStream()
		defer stopClose()
		if err := writeSSE(w, "", "connected", []byte(`{"status":"connected"}`)); err != nil {
			logger.DebugContext(streamCtx, "Write notification SSE connected failed", "event", "notification_sse.write_failed", "error_type", fmt.Sprintf("%T", err))
			return
		}
		if err := w.Flush(); err != nil {
			return
		}
		ticker := time.NewTicker(15 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-streamCtx.Done():
				return
			case <-ticker.C:
				if _, err := fmt.Fprint(w, ": keep-alive\n\n"); err != nil {
					return
				}
				if err := w.Flush(); err != nil {
					return
				}
			case ev := <-ch:
				raw, err := json.Marshal(ev)
				if err != nil {
					continue
				}
				eventID := ""
				if ev.Notification != nil {
					eventID = ev.Notification.ID.String()
				}
				if err := writeSSE(w, eventID, ev.Event, raw); err != nil {
					return
				}
				if err := w.Flush(); err != nil {
					return
				}
			}
		}
	})
	if err := c.SendStream(&sseResponseStream{ReadCloser: body, cancel: func() {
		unsubscribe()
		cancelStream()
	}}); err != nil {
		_ = body.Close()
		unsubscribe()
		cancelStream()
		stopClose()
		return err
	}
	return nil
}
