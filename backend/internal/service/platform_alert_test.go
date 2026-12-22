package service

import (
	"testing"
	"time"

	"github.com/google/uuid"
	"infranexus/internal/domain"
)

func TestPlatformRules(t *testing.T) {
	at := time.Now().UTC().Truncate(time.Second)
	since := at.Add(-6 * time.Minute)
	free := int64(400 << 20)
	runtime := &domain.NodeRuntime{Free: &free, Lag: 15000, Since: since}
	node := domain.OverviewNode{ID: uuid.New(), Online: true, Heartbeat: &at, Depth: 500, Since: &since, Runtime: runtime}
	p := platformInput{node: node, generation: 1, approved: since, rate: domain.PlatformRateSample{Success: 16, Total: 20}, expected: 10, stale: 2, affected: 1}
	checks := map[string]*domain.PlatformCheck{}
	active := map[string]*domain.Incident{}
	actions := map[string]string{}
	run := func() {
		runtime.At = at
		p.rate.Latest = at
		for _, s := range p.signals(at).Checks {
			if checks[s.Code] == nil {
				checks[s.Code] = &domain.PlatformCheck{}
				active[s.Code] = &domain.Incident{NodeID: &node.ID}
			}
			actions[s.Code] = checks[s.Code].Advance(active[s.Code], s, at)
		}
	}
	for i := range 21 {
		run()
		if i < 2 && active[domain.PlatformOverload].ID != uuid.Nil || i < 20 && active[domain.PlatformStale].ID != uuid.Nil {
			t.Fatal("premature alarm")
		}
		at = at.Add(15 * time.Second)
	}
	if len(checks) != 6 {
		t.Fatal("rule count")
	}
	for code, a := range active {
		if (a.ID == uuid.Nil) != (code == domain.PlatformOffline) {
			t.Fatal("bad trigger", code)
		}
	}
	p.node.Online = false
	run()
	if actions[domain.PlatformOffline] != "opened" {
		t.Fatal("no offline alarm")
	}
	for code, a := range active {
		if code != domain.PlatformOffline && !a.AutoMuted {
			t.Fatal("missing suppression", code)
		}
	}
	at = at.Add(15 * time.Second)
	p.node.Online = true
	p.node.Depth = 0
	p.stale = 0
	p.rate.Success = 20
	runtime.Lag = 0
	free = 3 << 30
	run()
	run()
	for code, a := range active {
		if a.Pending != 1 || a.EndedAt != nil {
			t.Fatal("reused evidence", code)
		}
	}
	at = at.Add(15 * time.Second)
	run()
	for code, a := range active {
		if a.State != "recovered" || a.AutoMuted {
			t.Fatal("not recovered", code)
		}
	}
}
func TestPlatformInsufficientEvidence(t *testing.T) {
	now := time.Now()
	p := platformInput{node: domain.OverviewNode{Online: true}, rate: domain.PlatformRateSample{Total: 19, Latest: now}}
	for _, s := range p.signals(now).Checks {
		if s.Bad || s.Healthy {
			t.Fatal("unknown is not a recovery", s.Code)
		}
	}
}

func TestPlatformSkippedCycles(t *testing.T) {
	start := time.Now()
	c := domain.PlatformCheck{}
	a := domain.Incident{}
	for i := range 4 {
		at := start.Add(time.Duration(i) * 15 * time.Second)
		c.Advance(&a, domain.PlatformSignal{Code: domain.PlatformOverload, Session: &start, Evidence: at, Skipped: int64(i), Delay: 30 * time.Second, Level: "warning"}, at)
		if (a.ID != uuid.Nil) != (i == 3) {
			t.Fatal("skipped cycles", i)
		}
	}
}
