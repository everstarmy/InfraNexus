package schedule

import (
	"testing"
	"time"

	"infranexus/internal/domain"
)

func TestRuntimeLagAndCounters(t *testing.T) {
	f := setup(t, 1, 1)
	f.add(domain.Probe)
	f.add(domain.Health)
	var m Monitor
	start := f.now
	m.Record(f.Dispatch(), f.now)
	a := m.Sample(f.now, nil)
	f.now = f.now.Add(620 * time.Second)
	d := f.Dispatch()
	m.Record(d, f.now)
	b := m.Sample(f.now, nil)
	if a.CPU != nil || b.CPU == nil || b.Heap <= 0 || b.Goroutines < 1 || b.Skipped < 19 || b.Merged < 1 || b.Lag < 590000 || b.Since != start {
		t.Fatalf("bad sample %+v", b)
	}
	later := m.Sample(f.now.Add(time.Minute), nil)
	if later.Lag != 0 || later.Skipped != b.Skipped || later.Merged != b.Merged || m.Latest() != later {
		t.Fatal("rolling lag or cumulative counter")
	}
}
