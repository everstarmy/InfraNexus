package service

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log/slog"
	"slices"
	"sync"
	"time"

	"github.com/google/uuid"

	apperr "infranexus/internal/core/errors"
	"infranexus/internal/core/logger"
	"infranexus/internal/core/requestmeta"
	"infranexus/internal/core/secret"
	"infranexus/internal/domain"
	"infranexus/internal/service/schedule"
)

// One active center worker per database. Satellite runtimes are separate.
type pollRuntime struct {
	monitor    schedule.Monitor
	leaseHours int
	paths      domain.FOSPathRepository
	cipher     *secret.Cipher
	repo       domain.PollRepository
	control    domain.CollectionControlService
	log        *slog.Logger
	mu         sync.RWMutex
	driver     domain.PollDriver
}

// A worker owns a single planner. The DB queue, not an HTTP request, owns
// the lifecycle of manual commands.
type pollWorker struct {
	*pollRuntime
	planner    domain.CollectionScheduler
	bindings   map[domain.PollKey]binding
	generation int64
	wg         sync.WaitGroup
}

type binding struct {
	validUntil  time.Time
	target      domain.PollTarget
	fingerprint string
	generation  int64
}

func NewPollService(repo domain.PollRepository, control domain.CollectionControlService, paths domain.FOSPathRepository, cipher *secret.Cipher, log *slog.Logger, hours int) domain.PollService {
	if hours == 0 {
		hours = 72
	}
	return &pollRuntime{leaseHours: hours, paths: paths, cipher: cipher, repo: repo, control: control, log: log.With("component", "collection.scheduler")}
}

func (s *pollRuntime) Policies(ctx context.Context) ([]domain.PollPolicy, error) {
	return s.repo.Policies(ctx)
}
func (s *pollRuntime) SetPolicy(ctx context.Context, actor uuid.UUID, p domain.PollPolicy) error {
	if actor == uuid.Nil || schedule.DefaultInterval(p.Capability) == 0 || p.Version < 0 || p.IntervalSeconds < 1 || p.IntervalSeconds > 604800 || p.TimeoutSeconds < 1 || p.TimeoutSeconds > 3600 {
		return apperr.ErrParamInvalid
	}
	if !slices.Contains([]string{"global", "server", "storage", "fc_switch"}, p.Scope) {
		id, err := uuid.Parse(p.Scope)
		if err != nil || id.String() != p.Scope {
			return apperr.ErrParamInvalid
		}
		if _, err = s.control.Devices(ctx, []uuid.UUID{id}); err != nil {
			return err
		}
	}
	return s.repo.SetPolicy(ctx, actor, p)
}

func (s *pollRuntime) Task(ctx context.Context, actor, id uuid.UUID) (domain.PollRecord, error) {
	if actor == uuid.Nil || id == uuid.Nil {
		return domain.PollRecord{}, apperr.ErrParamInvalid
	}
	return s.repo.Task(ctx, actor, id)
}

type policyKey struct {
	scope string
	cap   domain.Capability
}
type policies map[policyKey]domain.PollPolicy

func (p policies) resolve(d domain.CollectionDevice, c domain.Capability) domain.PollPolicy {
	for _, scope := range []string{d.DeviceID.String(), d.Category, "global"} {
		if v, ok := p[policyKey{scope, c}]; ok {
			return v
		}
	}
	return domain.PollPolicy{}
}

func (s *pollRuntime) settings(ctx context.Context) (policies, uuid.UUID, error) {
	rows, err := s.repo.Policies(ctx)
	if err != nil {
		return nil, uuid.Nil, err
	}
	p := make(policies, len(rows))
	for _, row := range rows {
		p[policyKey{row.Scope, row.Capability}] = row
	}
	cat, err := s.control.Catalog(ctx)
	if err != nil {
		return nil, uuid.Nil, err
	}
	for _, n := range cat.Nodes {
		if n.Kind == "center" {
			return p, n.ID, nil
		}
	}
	return p, uuid.Nil, nil
}

func (s *pollRuntime) resolve(d domain.CollectionDevice, c domain.Capability, p policies, center uuid.UUID) (binding, bool) {
	policy := p.resolve(d, c)
	if !policy.Enabled || !d.Enabled || d.Block != "" || center == uuid.Nil {
		return binding{}, false
	}
	s.mu.RLock()
	driver := s.driver
	s.mu.RUnlock()
	if d.NodeID != center {
		if d.SatelliteGeneration < 1 || !domain.NativeCapability(d, c) {
			return binding{}, false
		}
	} else if driver == nil || !driver.Supports(d, c) {
		return binding{}, false
	}
	target := domain.PollTarget{Device: d, Policy: policy}
	data, err := json.Marshal(target)
	if err != nil {
		return binding{}, false
	}
	digest := sha256.Sum256(data)
	return binding{target: target, fingerprint: hex.EncodeToString(digest[:])}, true
}

var pollCapabilities = [...]domain.Capability{domain.Probe, domain.Configuration, domain.Health, domain.Performance, domain.Alerts}

func (s *pollRuntime) Available(ctx context.Context, rows []domain.CollectionDevice) error {
	p, center, err := s.settings(ctx)
	if err != nil {
		return err
	}
	for i, d := range rows {
		rows[i].CanProbe = s.canProbe(d, center)
		for _, c := range pollCapabilities {
			if _, ok := s.resolve(d, c, p, center); ok {
				rows[i].Runnable = append(rows[i].Runnable, c)
			}
		}
	}
	return nil
}

func (s *pollRuntime) lookup(ctx context.Context, id uuid.UUID, c domain.Capability) (binding, error) {
	p, center, err := s.settings(ctx)
	if err != nil {
		return binding{}, err
	}
	rows, err := s.control.Devices(ctx, []uuid.UUID{id})
	if err != nil {
		return binding{}, err
	}
	b, ok := s.resolve(rows[0], c, p, center)
	if !ok {
		return binding{}, apperr.ErrResourceConflict.WithMessage("当前设备、策略或执行器不支持此采集任务")
	}
	return b, nil
}

func (s *pollRuntime) Immediate(ctx context.Context, actor, id uuid.UUID, c domain.Capability, version int64) (domain.PollRecord, error) {
	var zero domain.PollRecord
	if actor == uuid.Nil || version < 1 || schedule.DefaultInterval(c) == 0 {
		return zero, apperr.ErrParamInvalid
	}
	now := time.Now().UTC()
	b, err := s.lookup(ctx, id, c)
	if err != nil {
		return zero, err
	}
	if b.target.Device.Version != version {
		return zero, apperr.ErrResourceConflict
	}
	d := b.target.Device
	var node *uuid.UUID
	if d.SatelliteGeneration > 0 {
		node = &d.NodeID
	}
	return s.repo.Enqueue(ctx, domain.PollRecord{SatelliteID: node, SatelliteGeneration: d.SatelliteGeneration, ID: uuid.New(), DeviceID: id, EndpointID: b.target.Device.EndpointID, Capability: c, Version: version, Fingerprint: b.fingerprint, ActorID: &actor, RequestID: requestmeta.RequestID(ctx), State: "queued", QueuedAt: now, Deadline: now.Add(90 * time.Second)})
}

func (s *pollRuntime) RuntimeMetrics() *domain.NodeRuntime { return s.monitor.Latest() }

func (s *pollRuntime) Run(ctx context.Context, driver domain.PollDriver) {
	if driver == nil {
		// Recover overdue rows even if the previous driver is no longer installed.
		ticker := time.NewTicker(30 * time.Second)
		defer ticker.Stop()
		for ctx.Err() == nil {
			s.monitor.CenterSample()
			if err := s.repo.Expire(requestmeta.WithSQLPoll(ctx)); err != nil && ctx.Err() == nil {
				s.failure(ctx, err)
			}
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
			}
		}
		return
	}
	s.mu.Lock()
	if s.driver != nil {
		s.mu.Unlock()
		return
	}
	s.driver = driver
	s.mu.Unlock()
	defer func() { s.mu.Lock(); s.driver = nil; s.mu.Unlock() }()
	planner, err := schedule.New(time.Now, 32, 16)
	if err != nil {
		s.failure(ctx, err)
		return
	}
	w := &pollWorker{pollRuntime: s, planner: planner, bindings: map[domain.PollKey]binding{}}
	defer w.wg.Wait()
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for ctx.Err() == nil {
		s.monitor.CenterSample()
		if err := w.tick(ctx); err != nil && ctx.Err() == nil {
			s.failure(ctx, err)
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (s *pollRuntime) failure(ctx context.Context, err error) {
	s.log.ErrorContext(ctx, "Collection operation failed", append([]any{"event", "collection.operation_failed"}, logger.SafeError(err)...)...)
}

func (w *pollWorker) refresh(ctx context.Context) error {
	ids, err := w.repo.Candidates(ctx)
	if err != nil {
		return err
	}
	p, center, err := w.settings(ctx)
	if err != nil {
		return err
	}
	next := make(map[domain.PollKey]binding)
	for batch := range slices.Chunk(ids, 500) {
		rows, err := w.control.Devices(ctx, batch)
		if err != nil {
			return err
		}
		for _, d := range rows {
			if d.NodeID != center {
				continue
			}
			for _, c := range pollCapabilities {
				b, ok := w.resolve(d, c, p, center)
				if !ok {
					continue
				}
				k := domain.PollKey{Endpoint: d.EndpointID, Capability: c}
				// The local center renews only after the latest successful
				// eligibility check. Satellite leases have a separate authority.
				now := time.Now()
				if old, ok := w.bindings[k]; ok && old.fingerprint == b.fingerprint && now.Before(old.validUntil) {
					if old.validUntil.Sub(now) > time.Hour {
						next[k] = old
						continue
					}
					b.generation = old.generation
				} else {
					w.generation++
					b.generation = w.generation
				}
				b.validUntil = now.Add(24 * time.Hour)
				a := domain.PollAssignment{PollKey: k, Category: d.Category, Version: b.generation, CredentialID: d.CredentialID, CredentialVersion: d.CredentialVersion, Interval: time.Duration(b.target.Policy.IntervalSeconds) * time.Second, Timeout: time.Duration(b.target.Policy.TimeoutSeconds) * time.Second, ValidUntil: b.validUntil, Enabled: true}
				if err := w.planner.Assign(a); err != nil {
					return err
				}
				next[k] = b
			}
		}
	}
	for k := range w.bindings {
		if _, ok := next[k]; !ok {
			w.generation++
			if err := w.planner.Assign(domain.PollAssignment{PollKey: k, Version: w.generation}); err != nil {
				return err
			}
		}
	}
	w.bindings = next
	return nil
}

func (w *pollWorker) tick(ctx context.Context) error {
	poll := requestmeta.WithSQLPoll(ctx)
	queued, err := w.repo.Pending(poll)
	if err != nil {
		return err
	}
	if err = w.refresh(poll); err != nil {
		return err
	}
	manual := map[uuid.UUID]domain.PollRecord{}
	for _, r := range queued {
		k := domain.PollKey{Endpoint: r.EndpointID, Capability: r.Capability}
		b, ok := w.bindings[k]
		if !ok || r.Fingerprint != b.fingerprint || w.planner.Restore(k, b.generation, r.ID, r.QueuedAt) != nil {
			r.State, r.Reason = "canceled", "stale_or_blocked"
			if err := w.repo.End(ctx, r, domain.PollResult{}); err != nil {
				w.failure(ctx, err)
			}
			continue
		}
		manual[r.ID] = r
	}
	dispatch := w.planner.Dispatch()
	w.monitor.Record(dispatch, time.Now())
	for _, task := range dispatch.Start {
		b := w.bindings[task.PollKey]
		r, ok := manual[task.ID]
		if task.Manual && !ok {
			w.release(ctx, task, domain.PollOK, 0)
			continue
		}
		if !task.Manual {
			r = domain.PollRecord{ID: task.ID, DeviceID: b.target.Device.DeviceID, EndpointID: task.Endpoint, Version: b.target.Device.Version, Fingerprint: b.fingerprint, Capability: task.Capability, QueuedAt: task.Due}
		}
		r.StartedAt = &task.Started
		r.Deadline = task.Deadline
		r.State = "running"
		w.wg.Go(func() { w.execute(ctx, task, r) })
	}
	return nil
}

func (w *pollWorker) release(ctx context.Context, t domain.PollTask, f domain.PollFailure, wait time.Duration) {
	if err := w.planner.Finish(t, f, wait); err != nil && !errors.Is(err, schedule.ErrStale) && !errors.Is(err, schedule.ErrTimeout) {
		w.failure(ctx, err)
	}
}

func (w *pollWorker) execute(parent context.Context, task domain.PollTask, r domain.PollRecord) {
	actor := ""
	if r.ActorID != nil {
		actor = r.ActorID.String()
		parent = requestmeta.WithRequestID(parent, r.RequestID)
	}
	parent = requestmeta.WithTask(parent, r.ID.String(), actor)
	ctx, cancel := context.WithDeadline(parent, r.Deadline)
	defer cancel()
	result := domain.PollResult{}
	defer func() { w.release(parent, task, result.Failure, result.RetryAfter) }()
	if err := w.repo.Start(ctx, r); err != nil {
		w.failure(parent, err)
		return
	}
	b, err := w.lookup(ctx, r.DeviceID, r.Capability)
	if err == nil && b.fingerprint == r.Fingerprint {
		b.target.Serial, err = w.repo.Serial(ctx, r.DeviceID)
		if err == nil && b.target.Serial != "" && ctx.Err() == nil {
			r.PeriodSeconds = b.target.Policy.IntervalSeconds
			started := time.Now()
			result = w.driver.Collect(ctx, b.target)
			duration := time.Since(started).Milliseconds()
			r.DurationMS = &duration
			b, err = w.lookup(ctx, r.DeviceID, r.Capability)
		} else {
			b = binding{}
		}
	}
	r.State = "succeeded"
	switch {
	case errors.Is(ctx.Err(), context.Canceled):
		r.State, r.Reason = "canceled", "shutdown"
	case ctx.Err() != nil:
		r.State, r.Reason = "expired", "timeout"
		result.Failure = domain.PollTimeout
	case err != nil || b.fingerprint != r.Fingerprint:
		r.State, r.Reason = "canceled", "stale"
		result = domain.PollResult{}
	case result.Failure != domain.PollOK:
		switch result.Failure {
		case domain.PollIdentity, domain.PollNetwork, domain.PollAuth, domain.PollTLS, domain.PollForbidden, domain.PollUnsupported, domain.PollLimited, domain.PollTransient, domain.PollParse, domain.PollTimeout:
		default:
			result.Failure = domain.PollParse
		}
		r.State, r.Reason = "failed", string(result.Failure)
	case result.Observation != nil && validateObservation(*result.Observation, b.target.Device.Category) != nil:
		r.State, r.Reason = "failed", "parse"
		result.Failure = domain.PollParse
	}
	if conflict, ok := errors.AsType[*apperr.DomainError](err); err != nil && ctx.Err() == nil && (!ok || conflict.BizCode != apperr.ErrResourceConflict.BizCode) {
		w.failure(parent, err)
	}
	if r.State != "succeeded" {
		result.Observation = nil
		result.Events = nil
	}
	if r.State == "failed" {
		w.log.ErrorContext(parent, "Collection failed", "event", "collection.failed", "reason", r.Reason)
	}
	if result.AddressID != uuid.Nil {
		r.AddressID = &result.AddressID
	}
	finish, stop := context.WithTimeout(context.WithoutCancel(parent), 5*time.Second)
	defer stop()
	if err := w.repo.End(finish, r, result); err != nil {
		w.failure(finish, err)
		// A rolled-back observation must not strand the task in running.
		if (result.Observation != nil || result.Events != nil) && finish.Err() == nil {
			r.State, r.Reason = "failed", "storage"
			if markErr := w.repo.End(finish, r, domain.PollResult{}); markErr != nil {
				w.failure(finish, markErr)
			}
		}
	}
}

func (s *pollRuntime) canProbe(d domain.CollectionDevice, center uuid.UUID) bool {
	d.Enabled = false
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.driver != nil && d.EndpointID != uuid.Nil && d.NodeID == center && center != uuid.Nil && collectionBlock(d) == "" && s.driver.Supports(d, domain.Probe)
}

// TestConnection has no task, observation, event or address-selection writes.
func (s *pollRuntime) TestConnection(ctx context.Context, id uuid.UUID, version int64) (domain.ProbeReport, error) {
	var report domain.ProbeReport
	if id == uuid.Nil || version < 1 {
		return report, apperr.ErrParamInvalid
	}
	ctx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	_, center, err := s.settings(ctx)
	if err != nil {
		return report, err
	}
	rows, err := s.control.Devices(ctx, []uuid.UUID{id})
	if err != nil {
		return report, err
	}
	d := rows[0]
	if d.Version != version || !s.canProbe(d, center) {
		return report, apperr.ErrResourceConflict
	}
	serial, err := s.repo.Serial(ctx, id)
	if err != nil {
		return report, err
	}
	if serial == "" {
		return report, apperr.ErrResourceConflict
	}
	s.mu.RLock()
	driver := s.driver
	s.mu.RUnlock()
	if driver == nil {
		return report, apperr.ErrResourceConflict
	}
	result := driver.Collect(ctx, domain.PollTarget{TestOnly: true, Device: d, Serial: serial, Policy: domain.PollPolicy{Capability: domain.Probe}})
	return domain.ProbeReport{Failure: result.Failure, AddressID: result.AddressID}, nil
}
