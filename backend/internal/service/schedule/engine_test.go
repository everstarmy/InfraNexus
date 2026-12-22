package schedule

import (
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"infranexus/internal/domain"
)

type fixture struct {
	domain.CollectionScheduler
	now time.Time
	t   *testing.T
}

func setup(t *testing.T, total, perType int) *fixture {
	f := &fixture{now: time.Unix(1000000, 0), t: t}
	var err error
	f.CollectionScheduler, err = New(func() time.Time { return f.now }, total, perType)
	if err != nil {
		t.Fatal(err)
	}
	return f
}
func (f *fixture) add(c domain.Capability) domain.PollAssignment {
	a := domain.PollAssignment{PollKey: domain.PollKey{Endpoint: uuid.New(), Capability: c}, Category: "fc_switch", Version: 1, Enabled: true, Timeout: 5 * time.Minute, ValidUntil: f.now.Add(time.Hour), CredentialID: uuid.New(), CredentialVersion: 1}
	f.assign(a)
	return a
}
func (f *fixture) assign(a domain.PollAssignment) {
	f.t.Helper()
	if err := f.Assign(a); err != nil {
		f.t.Fatal(err)
	}
}
func (f *fixture) request(a domain.PollAssignment) uuid.UUID {
	f.t.Helper()
	id, err := f.Immediate(a.PollKey, a.Version)
	if err != nil {
		f.t.Fatal(err)
	}
	return id
}
func (f *fixture) one() domain.PollTask {
	f.t.Helper()
	d := f.Dispatch()
	if len(d.Start) != 1 {
		f.t.Fatalf("started %d tasks, want one", len(d.Start))
	}
	return d.Start[0]
}

func TestCadence(t *testing.T) {
	for c, period := range map[domain.Capability]time.Duration{domain.Probe: 30 * time.Second, domain.Configuration: 6 * time.Hour, domain.Health: 5 * time.Minute, domain.Performance: time.Minute, domain.Alerts: time.Minute} {
		t.Run(string(c), func(t *testing.T) {
			f := setup(t, 1, 1)
			a := f.add(c)
			st, _ := f.Status(a.PollKey)
			if st.Next.Before(f.now) || !st.Next.Before(f.now.Add(30*time.Second)) {
				t.Fatal("invalid phase")
			}
			f.now = st.Next
			f.assign(a)
			task := f.one()
			f.now = f.now.Add(3 * period)
			if c == domain.Configuration {
				f.now = st.Next.Add(time.Minute)
			}
			if len(f.Dispatch().Start) > 0 {
				t.Fatal("overlap")
			}
			after, _ := f.Status(a.PollKey)
			if c == domain.Configuration {
				if !after.Next.Equal(st.Next.Add(period)) {
					t.Fatal("wrong configuration cadence")
				}
				return
			}
			if !after.Next.Equal(st.Next.Add(4 * period)) {
				t.Fatal("period drift")
			}
			if c == domain.Performance || c == domain.Probe {
				if after.Skipped != 3 {
					t.Fatal("incorrect skipped count")
				}
			} else if after.Coalesced != 2 {
				t.Fatal("missed merge")
			}
			if err := f.Finish(task, domain.PollOK, 0); (c == domain.Health && !errors.Is(err, ErrTimeout)) || (c != domain.Health && err != nil) {
				t.Fatalf("late result: %v", err)
			}
		})
	}
}

func TestManualBudget(t *testing.T) {
	f := setup(t, 1, 1)
	a, b := f.add(domain.Health), f.add(domain.Probe)
	f.request(a)
	busy := f.one()
	id := f.request(b)
	f.now = f.now.Add(89 * time.Second)
	if id != f.request(b) {
		t.Fatal("duplicate manual task")
	}
	if err := f.Finish(busy, domain.PollOK, 0); err != nil {
		t.Fatal(err)
	}
	task := f.one()
	if task.ID != id || task.Deadline.Sub(f.now) != time.Second {
		t.Fatal("queue extended deadline")
	}
	late := f.request(a)
	f.now = f.now.Add(90 * time.Second)
	d := f.Dispatch()
	if len(d.Expired) != 1 || d.Expired[0] != late {
		t.Fatal("queued timeout missing")
	}
	if !errors.Is(f.Finish(task, domain.PollOK, 0), ErrTimeout) {
		t.Fatal("late success accepted")
	}
}

func TestGenerationAndSharedCredential(t *testing.T) {
	f := setup(t, 1, 1)
	a := f.add(domain.Health)
	b := a
	b.Endpoint = uuid.New()
	f.assign(b)
	f.request(a)
	old := f.one()
	a.Version++
	f.assign(a)
	if err := f.Assign(old.PollAssignment); !errors.Is(err, ErrStale) {
		t.Fatal("rollback accepted")
	}
	if err := f.Finish(old, domain.PollAuth, 0); !errors.Is(err, ErrStale) {
		t.Fatal("stale result accepted")
	}
	f.request(a)
	current := f.one()
	if !errors.Is(f.Finish(old, domain.PollOK, 0), ErrStale) {
		t.Fatal("duplicate completion accepted")
	}
	if err := f.Finish(current, domain.PollAuth, 0); err != nil {
		t.Fatal(err)
	}
	if _, err := f.Immediate(b.PollKey, b.Version); !errors.Is(err, ErrBlocked) {
		t.Fatal("credential not blocked")
	}
	b.Version++
	b.CredentialVersion++
	f.assign(b)
	f.request(b)
	if task := f.one(); task.Endpoint != b.Endpoint {
		t.Fatal("rotated credential did not resume")
	}
}

func TestIsolationAndBackoff(t *testing.T) {
	f := setup(t, 2, 2)
	a := f.add(domain.Configuration)
	b := a
	b.Capability = domain.Probe
	f.assign(b)
	f.request(a)
	if err := f.Finish(f.one(), domain.PollForbidden, 0); err != nil {
		t.Fatal(err)
	}
	f.request(b)
	if err := f.Finish(f.one(), domain.PollNetwork, 0); err != nil {
		t.Fatal(err)
	}
	f.request(b)
	f.now = f.now.Add(59 * time.Second)
	if len(f.Dispatch().Start) != 0 {
		t.Fatal("network backoff bypassed")
	}
	f.now = f.now.Add(8 * time.Second)
	if err := f.Finish(f.one(), domain.PollOK, 0); err != nil {
		t.Fatal(err)
	}
	f.request(b)
	if err := f.Finish(f.one(), domain.PollLimited, 40*time.Second); err != nil {
		t.Fatal(err)
	}
	f.request(b)
	f.now = f.now.Add(39 * time.Second)
	if len(f.Dispatch().Start) != 0 {
		t.Fatal("ignored Retry-After")
	}
	f.now = f.now.Add(time.Second)
	if task := f.one(); task.Capability != domain.Probe {
		t.Fatal("wrong capability")
	}
}

func TestConcurrentRequestsAndFairness(t *testing.T) {
	f := setup(t, 1, 1)
	a := f.add(domain.Configuration)
	b := f.add(domain.Health)
	var wg sync.WaitGroup
	ids := make([]uuid.UUID, 32)
	for i := range ids {
		wg.Go(func() {
			id, err := f.Immediate(a.PollKey, a.Version)
			if err != nil {
				t.Error(err)
			}
			ids[i] = id
		})
	}
	wg.Wait()
	for _, id := range ids {
		if id != ids[0] {
			t.Fatal("concurrent requests not merged")
		}
	}
	f.now = f.now.Add(30 * time.Second)
	for range 3 {
		task := f.one()
		if !task.Manual {
			t.Fatal("manual priority lost")
		}
		if err := f.Finish(task, domain.PollOK, 0); err != nil {
			t.Fatal(err)
		}
		f.request(a)
	}
	if task := f.one(); task.Manual || task.Endpoint != b.Endpoint {
		t.Fatal("periodic task starved")
	}
}

func TestCapacityAndLease(t *testing.T) {
	f := setup(t, 2, 1)
	a := f.add(domain.Health)
	b := f.add(domain.Configuration)
	c := a
	c.Endpoint = uuid.New()
	c.Category = "storage"
	c.ValidUntil = f.now.Add(10 * time.Second)
	f.assign(c)
	d := c
	d.Endpoint = uuid.New()
	d.Category = "server"
	f.assign(d)
	for _, s := range []domain.PollAssignment{a, b, c, d} {
		f.request(s)
		f.now = f.now.Add(time.Second)
	}
	tasks := f.Dispatch().Start
	if len(tasks) != 2 || tasks[0].Endpoint != a.Endpoint || tasks[1].Endpoint != c.Endpoint || tasks[1].Deadline != c.ValidUntil {
		t.Fatal("node, category or lease limit failed")
	}
	f.now = c.ValidUntil
	if !errors.Is(f.Finish(tasks[1], domain.PollOK, 0), ErrStale) {
		t.Fatal("expired lease accepted")
	}
	result := f.Dispatch()
	if len(result.Start) > 0 || len(result.Expired) != 1 {
		t.Fatal("category capacity exceeded or expired lease retained")
	}
	if err := f.Finish(tasks[0], domain.PollOK, 0); err != nil {
		t.Fatal(err)
	}
	if task := f.one(); task.Endpoint != b.Endpoint {
		t.Fatal("capacity not released")
	}
}

func TestBoundedRetryAndRenewal(t *testing.T) {
	f := setup(t, 1, 1)
	a := f.add(domain.Configuration)
	first, _ := f.Status(a.PollKey)
	f.now = first.Next
	a.ValidUntil = a.ValidUntil.Add(time.Hour)
	f.assign(a)
	for range 3 {
		task := f.one()
		if task.Manual {
			t.Fatal("unexpected manual task")
		}
		if err := f.Finish(task, domain.PollLimited, 35*time.Second); err != nil {
			t.Fatal(err)
		}
		f.now = f.now.Add(34 * time.Second)
		if len(f.Dispatch().Start) > 0 {
			t.Fatal("early retry")
		}
		f.now = f.now.Add(time.Second)
	}
	if len(f.Dispatch().Start) > 0 {
		t.Fatal("retry budget exceeded")
	}
}

func TestEndpointSerialAndRevocation(t *testing.T) {
	f := setup(t, 4, 4)
	a := f.add(domain.Health)
	b := a
	b.Capability = domain.Performance
	f.assign(b)
	f.request(a)
	task := f.one()
	id := f.request(b)
	if len(f.Dispatch().Start) > 0 {
		t.Fatal("endpoint overlap")
	}
	b.Version++
	b.Enabled = false
	f.assign(b)
	result := f.Dispatch()
	if len(result.Expired) != 1 || result.Expired[0] != id {
		t.Fatal("queued command retained after stop")
	}
	if err := f.Finish(task, domain.PollOK, 0); err != nil {
		t.Fatal(err)
	}
	if _, err := f.Immediate(b.PollKey, b.Version); !errors.Is(err, ErrBlocked) {
		t.Fatal("stopped capability accepted")
	}
}

func TestRestoreOriginalBudget(t *testing.T) {
	f := setup(t, 1, 1)
	a := f.add(domain.Health)
	id := uuid.New()
	original := f.now.Add(-88 * time.Second)
	if err := f.Restore(a.PollKey, a.Version, id, original); err != nil {
		t.Fatal(err)
	}
	task := f.one()
	if task.ID != id || task.Deadline.Sub(f.now) != 2*time.Second {
		t.Fatal("restart extended manual task")
	}
}

func TestRenewalPastOriginalExpiry(t *testing.T) {
	f := setup(t, 1, 1)
	a := f.add(domain.Configuration)
	expiry := a.ValidUntil
	f.now = expiry.Add(-time.Minute)
	a.ValidUntil = expiry.Add(time.Hour)
	f.assign(a)
	f.now = expiry.Add(time.Second)
	id := f.request(a)
	if task := f.one(); task.ID != id {
		t.Fatal("renewal did not keep task executable")
	}
}
