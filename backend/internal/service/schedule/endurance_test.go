package schedule

import (
	"encoding/binary"
	"os"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"infranexus/internal/domain"
)

// Run the production scheduler with a virtual clock, not a wall-clock soak.
// Each operation occupies its endpoint for one tick. Each lease is refreshed
// hourly before expiration; a refresh must not cause an extra cold start.
func TestCollectionVirtualDay(t *testing.T) {
	if os.Getenv("INFRANEXUS_C14") != "1" {
		t.Skip("dedicated capacity run")
	}
	const nodes = 50
	const perNode = 100
	const day = 24 * time.Hour
	var wg sync.WaitGroup
	workers := make(chan struct{}, 4)
	type result struct {
		count int
		lag   time.Duration
	}
	var totals [nodes]result
	for node := range nodes {
		workers <- struct{}{}
		wg.Go(func() {
			defer func() { <-workers }()
			now := time.Unix(0, 0)
			s, err := New(func() time.Time { return now }, 32, 16)
			if err != nil {
				t.Error(err)
				return
			}
			var assignments []domain.PollAssignment
			counts := map[domain.PollKey]int{}
			for i := range perNode {
				var id uuid.UUID
				binary.BigEndian.PutUint64(id[8:], uint64(node*perNode+i+1))
				for _, c := range []domain.Capability{domain.Configuration, domain.Probe, domain.Health, domain.Performance, domain.Alerts} {
					assignments = append(assignments, domain.PollAssignment{PollKey: domain.PollKey{Endpoint: id, Capability: c}, Category: "fc_switch", CredentialID: id, CredentialVersion: 1, Version: 1, Enabled: true, Timeout: 10 * time.Second})
				}
			}
			for tick := range int(day / time.Second) {
				if tick%3600 == 0 {
					for _, a := range assignments {
						a.ValidUntil = now.Add(2 * time.Hour)
						if err := s.Assign(a); err != nil {
							t.Error(err)
							return
						}
					}
				}
				jobs := s.Dispatch()
				if len(jobs.Start) > 16 || len(jobs.Expired) > 0 {
					t.Error("capacity or expiry")
					return
				}
				var busy [16]uuid.UUID
				for i, job := range jobs.Start {
					for _, id := range busy[:i] {
						if id == job.Endpoint {
							t.Error("overlap")
							return
						}
					}
					busy[i] = job.Endpoint
					counts[job.PollKey]++
					totals[node].lag = max(totals[node].lag, now.Sub(job.Due))
				}
				totals[node].count += len(jobs.Start)
				now = now.Add(time.Second)
				for _, job := range jobs.Start {
					if err := s.Finish(job, domain.PollOK, 0); err != nil {
						t.Error(err)
						return
					}
				}
			}
			for _, a := range assignments {
				st, ok := s.Status(a.PollKey)
				want := int(day / DefaultInterval(a.Capability))
				if !ok || st.Skipped != 0 || st.Coalesced != 0 || counts[a.PollKey] < want-1 || counts[a.PollKey] > want || st.Next.Before(now.Add(-10*time.Second)) {
					t.Errorf("node=%d cap=%s runs=%d want=%d skipped=%d merged=%d", node, a.Capability, counts[a.PollKey], want, st.Skipped, st.Coalesced)
					return
				}
			}
		})
	}
	wg.Wait()
	var total result
	for _, v := range totals {
		total.count += v.count
		total.lag = max(total.lag, v.lag)
	}
	t.Logf("virtual_day nodes=%d devices=%d tasks=%d max_lag=%v", nodes, nodes*perNode, total.count, total.lag)
	if total.lag > 10*time.Second {
		t.Error("lag exceeded local budget")
	}
}
