// Package schedule implements the shared, pull-driven polling planner.
// Callers provide authorized assignments and execute returned tasks with
// their deadlines. The planner itself never opens device connections.
package schedule

import (
	"cmp"
	"crypto/sha256"
	"encoding/binary"
	"errors"
	"slices"
	"sync"
	"time"

	"github.com/google/uuid"

	"infranexus/internal/domain"
)

var (
	ErrTimeout = errors.New("collection deadline exceeded")
	ErrInvalid = errors.New("invalid collection assignment")
	ErrStale   = errors.New("stale collection generation or task")
	ErrBlocked = errors.New("polling disabled or suspended")
)

func DefaultInterval(c domain.Capability) time.Duration {
	switch c {
	case domain.Probe:
		return 30 * time.Second
	case domain.Configuration:
		return 6 * time.Hour
	case domain.Health:
		return 5 * time.Minute
	case domain.Performance, domain.Alerts:
		return time.Minute
	}
	return 0
}

func phase(k domain.PollKey, interval time.Duration) time.Duration {
	sum := sha256.Sum256(append(k.Endpoint[:], string(k.Capability)...))
	return time.Duration(binary.BigEndian.Uint64(sum[:8]) % uint64(min(interval, 30*time.Second)))
}

type slot struct {
	domain.PollAssignment
	domain.PollStatus
	pending  time.Time
	manual   *domain.PollTask
	retryAt  time.Time
	failures int
}

type credential struct {
	id      uuid.UUID
	version int64
}

type engine struct {
	mu             sync.Mutex
	now            func() time.Time
	total, perType int
	slots          map[domain.PollKey]*slot
	active         map[domain.PollKey]domain.PollTask
	denied         map[credential]bool
	expired        []uuid.UUID
	manualBurst    int
}

func New(now func() time.Time, total, perType int) (domain.CollectionScheduler, error) {
	if now == nil || total < 1 || perType < 1 {
		return nil, ErrInvalid
	}
	return &engine{now: now, total: total, perType: perType, slots: make(map[domain.PollKey]*slot), active: make(map[domain.PollKey]domain.PollTask), denied: make(map[credential]bool)}, nil
}

func (e *engine) Assign(a domain.PollAssignment) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	interval := DefaultInterval(a.Capability)
	if interval == 0 || a.Endpoint == uuid.Nil || a.Version < 1 {
		return ErrInvalid
	}
	if a.Interval == 0 {
		a.Interval = interval
	}
	if a.Enabled && (a.Interval < time.Second || a.Timeout <= 0 || a.Category == "" || a.ValidUntil.IsZero() || a.CredentialID == uuid.Nil || a.CredentialVersion < 1) {
		return ErrInvalid
	}
	if s := e.slots[a.PollKey]; s != nil {
		// A renewal may extend the lease without rephasing the schedule or
		// clearing an authentication hold. In-flight deadlines remain unchanged.
		previous := s.PollAssignment
		if a.ValidUntil.After(previous.ValidUntil) && e.now().Before(previous.ValidUntil) {
			previous.ValidUntil = a.ValidUntil
		}
		if previous == a {
			s.ValidUntil = a.ValidUntil
			return nil
		}
		if a.Version <= s.Version {
			return ErrStale
		}
		if s.manual != nil {
			e.expired = append(e.expired, s.manual.ID)
		}
	}
	s := &slot{PollAssignment: a}
	if a.Enabled {
		s.Next = e.now().Add(phase(a.PollKey, a.Interval))
	}
	if e.denied[credential{a.CredentialID, a.CredentialVersion}] {
		s.Blocked = domain.PollAuth
	}
	e.slots[a.PollKey] = s
	return nil
}

func (e *engine) Status(k domain.PollKey) (domain.PollStatus, bool) {
	e.mu.Lock()
	defer e.mu.Unlock()
	s, ok := e.slots[k]
	if !ok {
		return domain.PollStatus{}, false
	}
	return s.PollStatus, true
}

func (s *slot) eligible(now time.Time) bool {
	return s.Enabled && s.Blocked == domain.PollOK && now.Before(s.ValidUntil)
}

func (e *engine) Immediate(k domain.PollKey, version int64) (uuid.UUID, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	s := e.slots[k]
	if s == nil || s.Version != version {
		return uuid.Nil, ErrStale
	}
	now := e.now()
	if !s.eligible(now) {
		return uuid.Nil, ErrBlocked
	}
	if t, ok := e.active[k]; ok && t.Version == version && t.Manual && now.Before(t.Deadline) {
		return t.ID, nil
	}
	if s.manual != nil {
		if now.Before(s.manual.Deadline) {
			return s.manual.ID, nil
		}
		e.expired = append(e.expired, s.manual.ID)
	}
	s.manual = &domain.PollTask{PollAssignment: s.PollAssignment, ID: uuid.New(), Manual: true, Due: now, Deadline: now.Add(90 * time.Second)}
	return s.manual.ID, nil
}

// Advance from the scheduled instant, never from completion time.
func (s *slot) advance(now time.Time, busy bool) {
	if now.Before(s.Next) {
		return
	}
	count := int64(now.Sub(s.Next)/s.Interval) + 1
	s.Next = s.Next.Add(time.Duration(count) * s.Interval)
	if s.Capability == domain.Performance || s.Capability == domain.Probe {
		s.Skipped += count
		if !busy {
			if s.pending.IsZero() {
				s.Skipped--
				s.pending = s.Next.Add(-s.Interval)
			}
		}
		return
	}
	if s.pending.IsZero() {
		s.pending = s.Next.Add(-time.Duration(count) * s.Interval)
		count--
	}
	s.Coalesced += count
}

func (e *engine) Dispatch() domain.PollDispatch {
	e.mu.Lock()
	defer e.mu.Unlock()
	now := e.now()
	var out domain.PollDispatch
	busy := map[uuid.UUID]bool{}
	counts := map[string]int{}
	for _, t := range e.active {
		busy[t.Endpoint] = true
		counts[t.Category]++
	}
	var manual, periodic []domain.PollTask
	for k, s := range e.slots {
		if s.manual != nil && (!now.Before(s.manual.Deadline) || !s.eligible(now)) {
			e.expired = append(e.expired, s.manual.ID)
			s.manual = nil
		}
		if !s.eligible(now) {
			continue
		}
		_, running := e.active[k]
		skipped, merged := s.Skipped, s.Coalesced
		s.advance(now, running)
		out.Skipped += s.Skipped - skipped
		out.Merged += s.Coalesced - merged
		if !s.pending.IsZero() && !now.Before(s.retryAt) {
			out.Lag = max(out.Lag, now.Sub(s.pending))
		}
		if busy[k.Endpoint] || now.Before(s.retryAt) {
			continue
		}
		if s.manual != nil {
			manual = append(manual, *s.manual)
		} else if !s.pending.IsZero() {
			periodic = append(periodic, domain.PollTask{PollAssignment: s.PollAssignment, Due: s.pending})
		}
	}
	out.Expired = e.expired
	e.expired = nil
	earlier := func(a, b domain.PollTask) int {
		if c := a.Due.Compare(b.Due); c != 0 {
			return c
		}
		if c := cmp.Compare(a.Endpoint.String(), b.Endpoint.String()); c != 0 {
			return c
		}
		return cmp.Compare(a.Capability, b.Capability)
	}
	slices.SortFunc(manual, earlier)
	slices.SortFunc(periodic, earlier)
	for len(e.active) < e.total && (len(manual)+len(periodic) > 0) {
		var t domain.PollTask
		if len(manual) > 0 && (len(periodic) == 0 || e.manualBurst < 3) {
			t, manual = manual[0], manual[1:]
		} else {
			t, periodic = periodic[0], periodic[1:]
		}
		if busy[t.Endpoint] || counts[t.Category] >= e.perType {
			continue
		}
		s := e.slots[t.PollKey]
		if t.Manual {
			s.manual = nil
			e.manualBurst++
		} else {
			t.ID = uuid.New()
			e.manualBurst = 0
		}
		// A manual read also services any outstanding periodic read for this key.
		s.pending = time.Time{}
		t.Started = now
		limit := now.Add(t.Timeout)
		if !t.Manual || limit.Before(t.Deadline) {
			t.Deadline = limit
		}
		if t.ValidUntil.Before(t.Deadline) {
			t.Deadline = t.ValidUntil
		}
		e.active[t.PollKey] = t
		busy[t.Endpoint] = true
		counts[t.Category]++
		out.Start = append(out.Start, t)
	}
	return out
}

// Finish releases the endpoint only after the worker has stopped. An old
// worker cannot change the current generation or release a newer task.
func (e *engine) Finish(t domain.PollTask, failure domain.PollFailure, wait time.Duration) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	a, ok := e.active[t.PollKey]
	if !ok || a.ID != t.ID || a.Version != t.Version {
		return ErrStale
	}
	delete(e.active, t.PollKey)
	s := e.slots[t.PollKey]
	now := e.now()
	if s.Version != a.Version || !now.Before(a.ValidUntil) {
		return ErrStale
	}
	if !now.Before(a.Deadline) {
		failure = domain.PollTimeout
	}
	switch failure {
	case domain.PollAuth:
		key := credential{a.CredentialID, a.CredentialVersion}
		e.denied[key] = true
		for _, other := range e.slots {
			if other.CredentialID == key.id && other.CredentialVersion == key.version {
				other.Blocked = domain.PollAuth
			}
		}
	case domain.PollTLS, domain.PollIdentity:
		for _, other := range e.slots {
			if other.Endpoint == a.Endpoint {
				other.Blocked = failure
			}
		}
	case domain.PollForbidden, domain.PollUnsupported:
		s.Blocked = failure
	case domain.PollNetwork, domain.PollTimeout, domain.PollTransient:
		minutes := [...]int{1, 2, 5, 10, 30}
		delay := time.Duration(minutes[min(s.failures, len(minutes)-1)]) * time.Minute
		s.deferRetry(now.Add(delay+phase(s.PollKey, delay/10)), a.Manual)
		if failure == domain.PollTimeout {
			return ErrTimeout
		}
	case domain.PollLimited:
		s.deferRetry(now.Add(max(time.Second, wait)), a.Manual)
	case domain.PollOK, domain.PollParse:
		s.failures = 0
		s.retryAt = time.Time{}
	default:
		return ErrInvalid
	}
	return nil
}

// Allow at most two extra periodic reads between normal due times. A
// manual command never creates another command or extends its own budget.
func (s *slot) deferRetry(at time.Time, manual bool) {
	s.failures++
	s.retryAt = at
	if !manual && s.failures <= 2 && s.pending.IsZero() && at.Before(s.Next) && s.Capability != domain.Performance && s.Capability != domain.Probe {
		s.pending = at
	}
}

// Restore admits a persisted manual command without resetting its original
// queue time. Repeated scans of the same row are idempotent.
func (e *engine) Restore(k domain.PollKey, version int64, id uuid.UUID, at time.Time) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	s := e.slots[k]
	if s == nil || s.Version != version {
		return ErrStale
	}
	now := e.now()
	if id == uuid.Nil || !s.eligible(now) || !now.Before(at.Add(90*time.Second)) {
		return ErrBlocked
	}
	if s.manual != nil && s.manual.ID != id && now.Before(s.manual.Deadline) {
		return ErrBlocked
	}
	s.manual = &domain.PollTask{PollAssignment: s.PollAssignment, ID: id, Manual: true, Due: at, Deadline: at.Add(90 * time.Second)}
	return nil
}
