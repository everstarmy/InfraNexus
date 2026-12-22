package satellite

import (
	"context"
	"errors"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"slices"
	"sync"
	"time"

	"github.com/google/uuid"
	"google.golang.org/grpc"
	"infranexus/internal/core/requestmeta"
	"infranexus/internal/core/secret"
	"infranexus/internal/domain"
	"infranexus/internal/service/brocade"
	"infranexus/internal/service/schedule"
)

type active struct {
	life    context.Context
	cancel  context.CancelFunc
	lease   domain.SatelliteLease
	skipped int64
	domain.SatelliteAssignment
	version int64
}
type worker struct {
	monitor   schedule.Monitor
	nodeID    uuid.UUID
	notAfter  time.Time
	leases    snapshot
	queue     *outbox
	wake      chan struct{}
	endpoints *brocade.EndpointState
	Client
	conn    *grpc.ClientConn
	planner domain.CollectionScheduler
	current map[domain.PollKey]active
	version int64
	wg      sync.WaitGroup
}

func newWorker(c Client, conn *grpc.ClientConn) *worker {
	planner, _ := schedule.New(time.Now, 32, 16)
	return &worker{endpoints: brocade.NewEndpointState(), Client: c, conn: conn, planner: planner, current: map[domain.PollKey]active{}}
}
func (w *worker) tick(ctx context.Context, rows []domain.SatelliteAssignment) error {
	next := map[domain.PollKey]active{}
	for _, r := range rows {
		k := domain.PollKey{Endpoint: r.EndpointID, Capability: r.Capability}
		a := w.current[k]
		if a.Fingerprint != r.Fingerprint || r.ValidUntil.Before(a.ValidUntil) || !time.Now().Before(a.ValidUntil) {
			w.version++
			if a.cancel != nil {
				a.cancel()
			}
			a.life, a.cancel = context.WithCancel(ctx)
			a.skipped = 0
			a.version = w.version
		}
		a.SatelliteAssignment = r
		a.lease = w.leases[r.Fingerprint].Lease
		err := w.planner.Assign(domain.PollAssignment{PollKey: k, Version: a.version, Category: r.Category, CredentialID: r.CredentialID, CredentialVersion: r.CredentialVersion, Interval: time.Duration(r.IntervalSeconds) * time.Second, Timeout: time.Duration(r.TimeoutSeconds) * time.Second, ValidUntil: r.ValidUntil, Enabled: true})
		if err != nil {
			return err
		}
		next[k] = a
		if r.CommandID != uuid.Nil {
			if err = w.planner.Restore(k, a.version, r.CommandID, r.QueuedAt); err != nil {
				continue
			}
		}
	}
	for k := range w.current {
		if _, ok := next[k]; !ok {
			w.current[k].cancel()
			w.version++
			if err := w.planner.Assign(domain.PollAssignment{PollKey: k, Version: w.version}); err != nil {
				return err
			}
		}
	}
	w.current = next
	dispatch := w.planner.Dispatch()
	w.monitor.Record(dispatch, time.Now())
	for k, a := range next {
		if k.Capability != domain.Performance {
			continue
		}
		if s, ok := w.planner.Status(k); ok && s.Skipped > a.skipped {
			if err := w.queue.gap(ctx, uuid.New(), k.Capability, "skipped"); err != nil {
				return err
			}
			a.skipped = s.Skipped
			next[k] = a
		}
	}
	for _, t := range dispatch.Start {
		a := next[t.PollKey]
		w.wg.Go(func() { w.execute(a.life, t, a) })
	}
	return nil
}

type paths []domain.FOSPath

func (p paths) Paths(context.Context, domain.CollectionDevice) ([]domain.FOSPath, error) {
	return p, nil
}

func (w *worker) collect(ctx context.Context, job domain.SatelliteJob) domain.PollResult {
	d := w.Driver
	job.Target.Device.CredentialKind = "password"
	if d == nil {
		if len(job.Sealed) != len(job.Paths) {
			return domain.PollResult{Failure: domain.PollForbidden}
		}
		for j := range job.Paths {
			job.Paths[j].EncryptedPayload = job.Sealed[j]
		}
		cipher, err := secret.New(job.SessionKey)
		if err != nil {
			return domain.PollResult{Failure: domain.PollAuth}
		}
		d, err = w.endpoints.RoutedDriver(paths(job.Paths), cipher, job.Networks, w.DeviceRoots, w.Log, w.DeviceDial)
		if err != nil {
			return domain.PollResult{Failure: domain.PollForbidden}
		}
	}
	return d.Collect(ctx, job.Target)
}
func (w *worker) execute(parent context.Context, t domain.PollTask, a active) {
	ctx, cancel := context.WithDeadline(requestmeta.WithTask(parent, t.ID.String(), ""), t.Deadline)
	defer cancel()
	result := domain.PollResult{Failure: domain.PollTransient}
	defer func() { _ = w.planner.Finish(t, result.Failure, result.RetryAfter) }()
	cmd := domain.SatelliteCommand{DeviceID: a.DeviceID, TaskID: t.ID, Capability: t.Capability, Fingerprint: a.Fingerprint, Manual: t.Manual}
	job := a.lease.Job
	var err error
	if t.Manual {
		job, err = call[domain.SatelliteJob](ctx, w.conn, "Begin", cmd)
	}
	job.Paths = slices.Clone(job.Paths)
	if err != nil || job.Target.Device.DeviceID != a.DeviceID || job.Target.Device.EndpointID != t.Endpoint || job.Target.Policy.Capability != t.Capability || !time.Now().Before(job.Deadline) {
		return
	}
	ctx, stop := context.WithDeadline(ctx, job.Deadline)
	defer stop()
	if _, err = w.queue.db.ExecContext(ctx, "INSERT INTO executing VALUES(?,?)", t.ID.String(), t.Capability); err != nil {
		return
	}
	if err = w.queue.preferred(ctx, &job); err != nil {
		w.Log.WarnContext(ctx, "Address checkpoint unavailable", "component", "satellite", "event", "satellite.address_unavailable")
	}
	started := time.Now()
	result = w.collect(ctx, job)
	duration := time.Since(started).Milliseconds()
	started = started.UTC()
	persist, done := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer done()
	if result.Failure == domain.PollOK && result.AddressID != uuid.Nil {
		if err = w.queue.remember(persist, job.Target.Device, result.AddressID); err != nil {
			w.Log.WarnContext(persist, "Address checkpoint failed", "component", "satellite", "event", "satellite.address_failed")
		}
	}
	u := domain.SatelliteUpload{DurationMS: &duration, TaskID: t.ID, Result: result}
	if !t.Manual {
		u.Lease = a.lease.Token
		u.StartedAt = &started
	}
	if err = w.queue.put(persist, u, t.Capability); err != nil {
		w.Log.ErrorContext(persist, "Satellite queue write failed", "event", "satellite.queue_failed", "component", "satellite")
		return
	}
	if _, err = w.queue.db.ExecContext(persist, "DELETE FROM executing WHERE task=?", t.ID.String()); err != nil {
		w.Log.WarnContext(persist, "Task checkpoint retained", "component", "satellite", "event", "satellite.checkpoint_failed")
	}
	select {
	case w.wake <- struct{}{}:
	default:
	}
}

func (w *worker) transmit(ctx context.Context) {
	send := func(ctx context.Context, u []domain.SatelliteUpload) ([]receipt, error) {
		return call[[]receipt](ctx, w.conn, "UploadBatch", u)
	}
	backoff := time.Second
	for ctx.Err() == nil {
		more, err := w.queue.deliver(ctx, send)
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			w.Log.WarnContext(ctx, "Satellite delivery interrupted", "event", "satellite.delivery_interrupted", "component", "satellite", "rpc_code", status.Code(err).String())
			if errors.Is(err, invalid) || status.Code(err) == codes.FailedPrecondition {
				backoff = time.Second
			}
			if wait(ctx, backoff) != nil {
				return
			}
			backoff = min(backoff*2, 30*time.Second)
			continue
		}
		backoff = time.Second
		if more {
			continue
		}
		select {
		case <-ctx.Done():
			return
		case <-w.wake:
		case <-time.After(5 * time.Second):
		}
	}
}
