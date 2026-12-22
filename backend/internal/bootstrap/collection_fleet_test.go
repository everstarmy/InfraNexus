package bootstrap

import (
	"context"
	"fmt"
	"net"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"infranexus/internal/core/requestmeta"
	"infranexus/internal/domain"
	"infranexus/internal/repository"
	"infranexus/internal/service"
	"infranexus/internal/service/satellite"
)

type fleetProbe struct {
	satelliteFixtureDriver
	mu        sync.Mutex
	offline   bool
	expected  map[string]uuid.UUID
	duplicate bool
}

func (d *fleetProbe) Collect(ctx context.Context, p domain.PollTarget) domain.PollResult {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.offline {
		id := requestmeta.TaskID(ctx)
		if _, exists := d.expected[id]; exists || id == "" {
			d.duplicate = true
		}
		d.expected[id] = p.Device.DeviceID
	}
	return d.satelliteFixtureDriver.Collect(ctx, p)
}

// Twenty independent mTLS identities share one center. The driver never
// opens a device connection. Check task IDs rather than sampling queue depth.
func TestCollectionFleetRecovery(t *testing.T) {
	fleetRecovery(t, 100, 5, 1)
}
func TestCollectionThousandRecovery(t *testing.T) {
	fleetRecovery(t, 1000, 10, 1)
}
func fleetRecovery(t *testing.T, devices, period, cycles int) {
	const nodes = 20
	f := scaleFixture(t, devices)
	app := f.container
	dir := t.TempDir() + "/private"
	trust, cfg, err := satellite.Center(dir, []string{"127.0.0.1"}, repository.NewSatelliteRepository(app.DB))
	if err != nil {
		t.Fatal(err)
	}
	app.Trust = trust
	if err = app.DB.Exec("UPDATE mon_poll_policy SET enabled=(capability='probe'),interval_seconds=?,version=version+1", period).Error; err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), time.Duration(cycles)*180*time.Second)
	defer cancel()
	addr := "127.0.0.1:0"
	serve := func() func() {
		l, e := net.Listen("tcp", addr)
		if e != nil {
			t.Fatal(e)
		}
		addr = l.Addr().String()
		if cycles > 1 {
			_ = l.Close()
			return crashCenter(t, ctx, *app.Config, addr, dir)
		}
		life, stop := context.WithCancel(ctx)
		done := make(chan struct{})
		go func() { defer close(done); satellite.Serve(life, l, cfg, trust, app.Polls, app.Logger) }()
		return func() { stop(); <-done }
	}
	stop := serve()
	defer func() { stop() }()
	type pair struct {
		id   uuid.UUID
		code string
	}
	pairs := make(chan pair, nodes)
	driver := &fleetProbe{expected: map[string]uuid.UUID{}}
	var clients []satellite.Client
	for range nodes {
		clients = append(clients, satellite.Client{Address: addr, Directory: t.TempDir() + "/node", Driver: driver, Log: app.Logger, Pair: func(id uuid.UUID, _ string, code string) error {
			select {
			case pairs <- pair{id, code}:
				return nil
			case <-ctx.Done():
				return ctx.Err()
			}
		}})
	}
	launch := func() func() {
		run, halt := context.WithCancel(ctx)
		var wg sync.WaitGroup
		for _, client := range clients {
			wg.Go(func() {
				if e := client.Run(run); e != nil && run.Err() == nil {
					t.Errorf("client stopped %T", e)
				}
			})
		}
		return func() { halt(); wg.Wait() }
	}
	halt := launch()
	defer func() { halt() }()
	const path = "/collection/satellites"
	codes := map[uuid.UUID]string{}
	timeout := time.After(30 * time.Second)
	for len(codes) < nodes {
		select {
		case p := <-pairs:
			codes[p.id] = p.code
		case <-timeout:
			t.Fatal("pairing timeout", len(codes))
		}
	}
	list := func() []domain.SatelliteNode {
		return receivingOK[[]domain.SatelliteNode](t, f.app, "GET", path, f.token, nil)
	}
	registered := list()
	if len(registered) != nodes {
		t.Fatal("enrollment count", len(registered))
	}
	var endpoints []uuid.UUID
	if err = app.DB.Table("mon_endpoint").Order("id").Pluck("id", &endpoints).Error; err != nil || len(endpoints) != devices {
		t.Fatal("endpoint count", len(endpoints), err)
	}
	for i, n := range registered {
		receivingOK[bool](t, f.app, "POST", path+"/"+n.RequestID.String()+"/approve", f.token, map[string]any{"name": fmt.Sprintf("fleet-%d", i), "group": []string{"联验", "维护组"}[i%2], "pairing_code": codes[n.NodeID], "networks": []string{"10.41.0.0/24", "10.42.0.0/19"}})
		batch := endpoints[i*devices/nodes : (i+1)*devices/nodes]
		if err = app.DB.Exec("UPDATE mon_endpoint SET executor_id=?,version=version+1 WHERE id IN ?", n.NodeID, batch).Error; err != nil {
			t.Fatal(err)
		}
	}
	const policyPath = "/collection/alert-policy"
	policy := receivingOK[domain.PolicyPage](t, f.app, "GET", policyPath, f.token, nil)
	if policy.Nodes["维护组"] != nodes/2 {
		t.Fatal("group size", policy.Nodes)
	}
	policy.Config.Windows = []domain.AlertWindow{{Group: "维护组", Name: "分组断链演练", Start: time.Now().Add(-time.Minute), End: time.Now().Add(time.Hour)}}
	receivingOK[int64](t, f.app, "PUT", policyPath, f.token, policy.AlertPolicy)
	wait := func(since time.Time) {
		deadline := time.Now().Add(45 * time.Second)
		for {
			var covered int64
			if e := app.DB.Table("mon_poll_task").Where("state='succeeded' AND started_at>=?", since).Distinct("device_id").Count(&covered).Error; e != nil {
				t.Fatal(e)
			}
			if covered == int64(devices) {
				return
			}
			if time.Now().After(deadline) {
				t.Fatal("live coverage", covered)
			}
			time.Sleep(500 * time.Millisecond)
		}
	}
	wait(time.Now())
	for cycle := range cycles {
		t.Log("outage cycle", cycle+1)
		stop()
		start := time.Now()
		driver.mu.Lock()
		driver.expected = map[string]uuid.UUID{}
		driver.offline = true
		driver.mu.Unlock()
		time.Sleep(18 * time.Second)
		halt()
		driver.mu.Lock()
		before := len(driver.expected)
		beforeIDs := make(map[string]bool, before)
		for id := range driver.expected {
			beforeIDs[id] = true
		}
		driver.mu.Unlock()
		halt = launch()
		time.Sleep(18 * time.Second)
		halt()
		driver.mu.Lock()
		driver.offline = false
		driver.mu.Unlock()
		coverage := [2]map[uuid.UUID]bool{{}, {}}
		for id, device := range driver.expected {
			stage := 1
			if beforeIDs[id] {
				stage = 0
			}
			coverage[stage][device] = true
		}
		if driver.duplicate || len(coverage[0]) != devices || len(coverage[1]) != devices {
			t.Fatal("insufficient offline coverage", len(coverage[0]), len(coverage[1]))
		}
		for _, n := range list() {
			if n.Online {
				t.Fatal("heartbeat stale")
			}
		}
		monitor := service.NewPlatformMonitor(repository.NewCollectionOverviewRepository(app.DB), repository.NewPlatformRepository(app.DB), false, app.Polls.RuntimeMetrics, app.Logger, nil, nil)
		evaluate := func() int64 {
			t.Helper()
			if err := monitor.Evaluate(ctx, time.Now()); err != nil {
				t.Fatal(err)
			}
			page := receivingOK[domain.IncidentPage](t, f.app, "GET", incidentPath+"?scope=platform", f.token, nil)
			for _, a := range page.Items {
				if a.Code != domain.PlatformOffline || a.NodeID == nil {
					t.Fatal("secondary incident during outage", a.Code)
				}
			}
			return page.Platform.Active
		}
		if count := evaluate(); count != nodes {
			t.Fatal("offline count", count)
		}
		wantMuted := int64(nodes / 2)
		if cycle >= 2 {
			wantMuted = nodes
		} // Third opening in five minutes also activates flapping suppression.
		if page := receivingOK[domain.IncidentPage](t, f.app, "GET", incidentPath+"?scope=platform", f.token, nil); page.Platform.Muted != wantMuted {
			t.Fatal("maintenance isolation", page.Platform)
		}
		end := time.Now()
		stop = serve()
		halt = launch()
		type record struct {
			DurationMS   *int64
			ID, DeviceID uuid.UUID
			State        string
			Owned        bool
		}
		for {
			var rows []record
			if err = app.DB.Raw(`SELECT t.id,t.device_id,t.state,t.duration_ms,t.satellite_id=e.executor_id AS owned FROM mon_poll_task t JOIN mon_endpoint e ON e.id=t.endpoint_id WHERE t.started_at>=? AND t.started_at<?`, start.Add(-time.Second), end).Scan(&rows).Error; err != nil {
				t.Fatal(err)
			}
			matched := 0
			for _, r := range rows {
				if id, ok := driver.expected[r.ID.String()]; ok {
					if r.DurationMS == nil || *r.DurationMS >= 10000 || id != r.DeviceID || !r.Owned || r.State != "succeeded" {
						t.Fatal("replayed record mismatch", r.State)
					}
					matched++
				}
			}
			if matched == len(driver.expected) {
				t.Logf("fleet nodes=%d devices=%d outage=%v before=%d after=%d matched=%d drain=%v", nodes, devices, end.Sub(start), before, len(driver.expected)-before, matched, time.Since(end))
				break
			}
			if time.Since(end) > 45*time.Second {
				t.Fatal("recovery budget", matched, len(driver.expected))
			}
			time.Sleep(250 * time.Millisecond)
		}
		if count := evaluate(); count != nodes {
			t.Fatal("recovered with one heartbeat", count)
		}
		drained := time.Now()
		wait(end)
		for {
			online, depth, gaps := 0, int64(0), int64(0)
			for _, n := range list() {
				if n.Online && n.LastHeartbeatAt.After(drained) {
					online++
				}
				depth += n.QueueDepth
				gaps += n.GapCount
			}
			if gaps != 0 {
				t.Fatal("unexpected gaps", gaps)
			}
			if online == nodes && depth == 0 && time.Since(end) <= 60*time.Second {
				overview := receivingOK[domain.CollectionOverview](t, f.app, "GET", "/collection/overview", f.token, nil)
				if len(overview.Nodes) != nodes || overview.Durations.Count < int64(len(driver.expected)) {
					t.Fatal("missing fleet measurements")
				}
				for _, n := range overview.Nodes {
					if !n.Online || n.Runtime == nil || n.Runtime.CPU == nil || n.Runtime.Free == nil || n.Durations.Count == 0 || len(n.Queue) < 2 {
						t.Fatal("incomplete recovery telemetry", n.Name)
					}
				}
				if count := evaluate(); count != 0 {
					if time.Since(end) > 55*time.Second {
						t.Fatal("offline episodes not recovered", count)
					}
					time.Sleep(time.Second)
					continue
				}
				t.Log("fleet online, live coverage, queue clear, offline incidents recovered", time.Since(end))
				break
			}
			if time.Since(end) > 60*time.Second {
				t.Fatal("heartbeat/queue", online, depth)
			}
			time.Sleep(time.Second)
		}
	}
}
