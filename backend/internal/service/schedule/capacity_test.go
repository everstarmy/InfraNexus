package schedule

import (
	"encoding/binary"
	"testing"
	"time"

	"github.com/google/uuid"
	"infranexus/internal/domain"
)

// Use the runtime's one-second tick. One dispatch round represents one
// second of service; no hardware or network latency is inferred.
func TestCapacitySweep(t *testing.T) {
	for _, nodes := range []int{20, 50, 100} {
		var tasks int
		var skipped, merged int64
		start := time.Now()
		var maxLag time.Duration
		for node := range nodes {
			f := setup(t, 32, 16)
			seen := map[uuid.UUID]bool{}
			for index := range 5000 / nodes {
				var id uuid.UUID
				binary.BigEndian.PutUint64(id[8:], uint64(node*(5000/nodes)+index+1))
				for _, c := range []domain.Capability{domain.Configuration, domain.Health, domain.Performance, domain.Alerts, domain.Probe} {
					f.assign(domain.PollAssignment{PollKey: domain.PollKey{Endpoint: id, Capability: c}, Version: 1, Category: "fc_switch", CredentialID: id, CredentialVersion: 1, Timeout: 10 * time.Second, ValidUntil: f.now.Add(time.Hour), Enabled: true})
				}
			}
			for range 360 {
				d := f.Dispatch()
				if len(d.Start) > 16 || len(d.Expired) > 0 {
					t.Fatal("dispatch limit")
				}
				busy := map[uuid.UUID]bool{}
				for _, task := range d.Start {
					if busy[task.Endpoint] {
						t.Fatal("overlap")
					}
					busy[task.Endpoint] = true
					tasks++
					if task.Capability == domain.Performance {
						seen[task.Endpoint] = true
					}
					maxLag = max(maxLag, f.now.Sub(task.Due))
				}
				f.now = f.now.Add(time.Second)
				for _, task := range d.Start {
					if err := f.Finish(task, domain.PollOK, 0); err != nil {
						t.Fatal(err)
					}
				}
			}
			for _, slot := range f.CollectionScheduler.(*engine).slots {
				skipped += slot.Skipped
				merged += slot.Coalesced
			}
			if len(seen) != 5000/nodes {
				t.Fatal("missing initial performance collection", nodes, len(seen))
			}
		}
		if nodes >= 50 && (skipped != 0 || merged != 0) {
			t.Fatal("unexpected backlog", nodes, skipped, merged)
		}
		t.Logf("C14 schedulers=%d endpoints=5000 tasks=%d maxLag=%s skipped=%d merged=%d elapsed=%s", nodes, tasks, maxLag, skipped, merged, time.Since(start))
	}
}
