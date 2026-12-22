package satellite

import (
	"context"
	"errors"
	"log/slog"
	"slices"
	"sync"
	"time"

	"github.com/google/uuid"
	"infranexus/internal/domain"
)

var restartWorker = errors.New("satellite checkpoint complete")
var reloadWorker = errors.New("satellite reload")
var eventNames = []string{"satellite.address_failed", "satellite.address_unavailable", "satellite.checkpoint_failed", "satellite.delivery_interrupted", "satellite.disconnected", "satellite.listener_failed", "satellite.queue_failed", "satellite.heartbeat", "satellite.operation", "satellite.control_unavailable"}

func safeEvent(e string) bool { return slices.Contains(eventNames, e) }

type eventLog struct {
	mu     sync.Mutex
	events []string
	level  slog.LevelVar
}
type eventHandler struct {
	slog.Handler
	ring *eventLog
}

func (h eventHandler) Enabled(ctx context.Context, l slog.Level) bool {
	return l >= h.ring.level.Level() && h.Handler.Enabled(ctx, l)
}
func (h eventHandler) WithAttrs(a []slog.Attr) slog.Handler {
	return eventHandler{h.Handler.WithAttrs(a), h.ring}
}
func (h eventHandler) WithGroup(g string) slog.Handler {
	return eventHandler{h.Handler.WithGroup(g), h.ring}
}
func (h eventHandler) Handle(ctx context.Context, r slog.Record) error {
	r.Attrs(func(a slog.Attr) bool {
		if a.Key == "event" && safeEvent(a.Value.String()) {
			h.ring.mu.Lock()
			h.ring.events = append(h.ring.events, a.Value.String())
			if len(h.ring.events) > 32 {
				h.ring.events = h.ring.events[1:]
			}
			h.ring.mu.Unlock()
		}
		return true
	})
	return h.Handler.Handle(ctx, r)
}
func (w *worker) report(c localControl) domain.NodeReport {
	w.ring.mu.Lock()
	defer w.ring.mu.Unlock()
	return domain.NodeReport{Platform: platform(), Version: w.Version, Mode: c.Mode, Level: c.Level, Assignments: len(w.current), Events: slices.Clone(w.ring.events)}
}
func (w *worker) control(ctx context.Context, c *localControl) error {
	if w.Ready != nil {
		w.Ready()
	}
	if c.Switch != "" {
		updated, err := loadControl(w.Directory)
		if err != nil {
			return err
		}
		*c = updated
		if c.Switch != "" {
			return nil
		}
	}
	if c.ID != uuid.Nil {
		_, err := call[domain.OpsReply](ctx, w.conn, "Operate", domain.OpsRequest{ID: c.ID, Result: c.Result, Report: w.report(*c)})
		if err != nil {
			return err
		}
		c.ID = uuid.Nil
		c.Result = ""
		return storeControl(w.Directory, *c)
	}
	reply, err := call[domain.OpsReply](ctx, w.conn, "Operate", domain.OpsRequest{})
	if err != nil {
		return err
	}
	j := reply.Job
	if j.ID == uuid.Nil {
		return nil
	}
	if j.NodeID != c.Node || j.Generation != c.Generation || !time.Now().Before(j.ExpiresAt) || !slices.Contains(actions, j.Action) {
		return invalid
	}
	c.ID = j.ID
	c.Result = "succeeded"
	c.Expires = j.ExpiresAt
	reload := false
	switch j.Action {
	case "pause":
		c.Mode = "paused"
		reload = true
	case "stop":
		c.Mode = "stopped"
		reload = true
	case "start", "resume":
		c.Mode = "running"
		reload = true
	case "resync":
		reload = true
	case "debug", "info", "warn", "error":
		c.Level = j.Action
		reload = true
	case "diagnose", "test":
		if err = w.queue.checkpoint(ctx, time.Now()); err != nil {
			c.Result = "failed"
		}
	case "restart", "rollback", "upgrade":
		if !w.Supervised {
			c.Result = "failed"
			break
		}
		if j.Action == "upgrade" {
			if err = w.download(ctx, reply); err != nil {
				c.Result = "failed"
				break
			}
			c.Target = &reply.Release
		}
		c.Switch = j.Action
	}
	w.Log.InfoContext(ctx, "Satellite operation processed", "component", "satellite", "event", "satellite.operation", "operation", j.Action, "operation_id", j.ID)
	if err = storeControl(w.Directory, *c); err != nil {
		return invalid
	}
	if c.Switch != "" {
		return restartWorker
	}
	if reload {
		return reloadWorker
	}
	return nil
}
func (w *worker) download(ctx context.Context, reply domain.OpsReply) error {
	v := reply.Release
	if v.Platform != platform() || !verifyManifest(w.ReleaseKey, v) || reply.Job.ReleaseID == nil || *reply.Job.ReleaseID != v.ID {
		return invalid
	}
	data := reply.Data
	for !reply.Last {
		if len(data) >= maxBinary || !time.Now().Before(reply.Job.ExpiresAt) {
			return invalid
		}
		q := domain.OpsRequest{ID: reply.Job.ID, Offset: len(data)}
		next, err := call[domain.OpsReply](ctx, w.conn, "Operate", q)
		if err != nil || next.Job.ID != q.ID || next.Release.ID != v.ID || len(next.Data) == 0 {
			return invalid
		}
		data = append(data, next.Data...)
		reply = next
	}
	return stage(w.Directory, w.ReleaseKey, v, data)
}
