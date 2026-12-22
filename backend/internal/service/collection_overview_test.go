package service

import (
	"testing"
	"time"

	"github.com/google/uuid"
	"infranexus/internal/domain"
)

func TestCollectionOverviewFreshness(t *testing.T) {
	at := time.Now().UTC()
	a, b, n := uuid.New(), uuid.New(), uuid.New()
	sample := at.Add(-120 * time.Second)
	dev := func(id uuid.UUID) domain.CollectionDevice {
		return domain.CollectionDevice{DeviceID: id, Enabled: true, NodeID: n, Adapter: "h3c.redfish", Category: "server", CredentialKind: "password"}
	}
	snap := domain.OverviewSnapshot{
		Devices:    []domain.CollectionDevice{dev(a), dev(b), {}},
		Satellites: []domain.SatelliteNode{{NodeID: n, State: "approved", QueueDepth: 9}, {State: "revoked"}},
		Policies: []domain.PollPolicy{
			{Scope: "global", Capability: domain.Probe, Enabled: true, IntervalSeconds: 300},
			{Scope: "server", Capability: domain.Probe, Enabled: true, IntervalSeconds: 30},
			{Scope: a.String(), Capability: domain.Probe, Enabled: true, IntervalSeconds: 60},
			{Scope: "global", Capability: domain.Alerts, Enabled: true, IntervalSeconds: 30}},
		Checks: []domain.OverviewCheck{{DeviceID: a, Capability: domain.Probe, Sample: &sample}, {DeviceID: b, Capability: domain.Probe, Sample: &sample}},
		Counts: []domain.OverviewCount{{State: "expired", Bucket: 0, N: 2}, {State: "canceled", Bucket: 0, N: 3}, {State: "running", Bucket: -1, N: 1}},
	}
	out := (&overviewService{}).summarize(snap, domain.OverviewQuery{Page: 1, Size: 10, View: "devices", Filter: "stale", Node: n.String()}, at.Add(-time.Hour), at)
	if out.Enabled != 2 || out.Eligible != 3 || out.Fresh != 1 || out.Stale != 1 || out.Expected != 2 || out.Total != 1 || out.Devices[0].ID != b {
		t.Fatal("policy precedence or boundary")
	}
	if len(out.Nodes) != 1 || out.Nodes[0].Devices != 2 || out.Nodes[0].Online || out.Nodes[0].Depth != 9 || out.Trend[0].Failed != 2 || out.States["running"] != 1 {
		t.Fatal("queue or task classification")
	}
}

func TestRuntimeQueue(t *testing.T) {
	for _, tc := range []struct {
		name    string
		depths  []int64
		offline bool
		gap     time.Duration
		eta     int64
		rate    bool
	}{
		{"draining", []int64{40, 30, 20, 10}, false, 0, 10, true},
		{"rising", []int64{1, 2, 3, 4}, false, 0, 0, true},
		{"rebound", []int64{10, 7, 1, 2}, false, 0, 0, true},
		{"offline", []int64{9, 7, 5, 3}, true, 0, 0, false},
		{"restart", []int64{9, 7, 5, 3}, false, time.Minute, 0, false},
		{"new backlog", []int64{10, 0, 4, 3}, false, 0, 0, false},
		{"flat", []int64{4, 4, 4, 4}, false, 0, 0, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			now := time.Now()
			var samples []domain.NodeSample
			for i, d := range tc.depths {
				now = now.Add(10 * time.Second)
				if i == 2 {
					now = now.Add(tc.gap)
				}
				samples = append(samples, domain.NodeSample{QueuePoint: domain.QueuePoint{Depth: d, At: now}})
			}
			n := domain.OverviewNode{Heartbeat: &now, Online: !tc.offline, Depth: tc.depths[len(tc.depths)-1]}
			summarizeQueue(&n, samples)
			if (n.PerMinute != nil) != tc.rate || (n.DrainSeconds != nil) != (tc.eta > 0) || n.DrainSeconds != nil && *n.DrainSeconds != tc.eta {
				t.Fatal("rate/ETA", n)
			}
		})
	}
}
