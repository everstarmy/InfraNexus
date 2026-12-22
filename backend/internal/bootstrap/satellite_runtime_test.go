package bootstrap

import (
	"context"
	"encoding/json"
	"infranexus/internal/service"
	"infranexus/internal/service/brocade"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/google/uuid"
	"infranexus/internal/domain"
	"infranexus/internal/repository"
	"infranexus/internal/service/passive"
	"infranexus/internal/service/satellite"
)

type satelliteFixtureDriver struct{ reader domain.FOSReader }

func (satelliteFixtureDriver) Supports(domain.CollectionDevice, domain.Capability) bool { return true }
func (driver satelliteFixtureDriver) Collect(ctx context.Context, p domain.PollTarget) domain.PollResult {
	at := time.Now().UTC()
	if driver.reader != nil {
		r := brocade.NewReplayDriver(p.Device.DeviceID, driver.reader, at).Collect(ctx, p)
		r.AddressID = p.Device.AddressIDs[0]
		return r
	}
	r := domain.PollResult{ObservedAt: at, AddressID: p.Device.AddressIDs[0]}
	switch p.Policy.Capability {
	case domain.Probe:
	case domain.Alerts:
		r.Events = []domain.FOSLogEntry{}
	default:
		r.Observation = &domain.EquipmentObservation{ObservedAt: at, Source: "fixture", Health: "unknown"}
	}
	return r
}
func TestSatelliteRuntime(t *testing.T) {
	satelliteRoundTrip(t, nil)
}
func TestSatelliteBrocade(t *testing.T) {
	base := os.Getenv("FOS_CAPTURE_ROOT")
	if base == "" {
		t.Skip("external FOS capture root required")
	}
	for version, dir := range map[string]string{"8.2": "output-6510/brocade-6510-01", "9.1": "output-g620-full/g620-01"} {
		t.Run(version, func(t *testing.T) {
			root, err := os.OpenRoot(filepath.Join(base, dir))
			if err != nil {
				t.Fatal("capture unavailable")
			}
			defer root.Close()
			reader, _, err := repository.OpenFOSCapture(root.FS(), time.FixedZone("CST", 8*3600))
			if err != nil {
				t.Fatal("invalid capture")
			}
			body, err := reader.ReadFOS(t.Context(), "/rest/running/brocade-chassis/chassis", 0)
			var chassis struct {
				Serial string `json:"serial-number"`
			}
			if err != nil || json.Unmarshal(body, &chassis) != nil || chassis.Serial == "" {
				t.Fatal("missing identity")
			}
			satelliteRoundTrip(t, reader, chassis.Serial)
		})
	}
}
func satelliteRoundTrip(t *testing.T, reader domain.FOSReader, serial ...string) {
	f, d := pollFixture(t, serial...)
	ctx, cancel := context.WithTimeout(t.Context(), 65*time.Second)
	defer cancel()
	app := f.container
	timescale := reader != nil && os.Getenv("INFRANEXUS_REQUIRE_TIMESCALE") == "1"
	if timescale {
		if err := MigrateMetrics(app.DB); err != nil {
			t.Fatal(err)
		}
		control := service.NewCollectionControlService(repository.NewCollectionControlRepository(app.DB))
		app.Polls = service.NewPollService(repository.NewMetricPollRepository(app.DB), control, repository.NewFOSPaths(app.DB), app.Cipher, app.Logger, 72)
	}
	trust, cfg, err := satellite.Center(t.TempDir()+"/private", []string{"127.0.0.1"}, repository.NewSatelliteRepository(app.DB))
	if err != nil {
		t.Fatal(err)
	}
	app.Trust = trust
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{})
	ops, err := satellite.NewOperations(repository.NewOpsRepository(app.DB), "")
	if err != nil {
		t.Fatal(err)
	}
	go func() { defer close(done); satellite.ServeOps(ctx, l, cfg, trust, app.Polls, app.Logger, ops) }()
	defer func() { cancel(); <-done }()
	code := make(chan string, 1)
	acceptance := &acceptanceDriver{PollDriver: satelliteFixtureDriver{reader}}
	client := satellite.Client{Address: l.Addr().String(), Directory: t.TempDir() + "/node", Log: app.Logger, Driver: acceptance, Pair: func(_ uuid.UUID, _ string, c string) error { code <- c; return nil }}
	stopped := make(chan error, 1)
	clientCtx, stopClient := context.WithCancel(ctx)
	defer stopClient()
	go func() { defer close(stopped); stopped <- client.Run(clientCtx) }()
	var pair string
	select {
	case pair = <-code:
	case err := <-stopped:
		t.Fatalf("client stopped %v", err)
	case <-time.After(6 * time.Second):
		t.Fatal("missing application")
	}
	defer func() { cancel(); <-stopped }()
	const path = "/collection/satellites"
	nodes := func() []domain.SatelliteNode {
		return receivingOK[[]domain.SatelliteNode](t, f.app, "GET", path, f.token, nil)
	}
	list := nodes()
	if len(list) != 1 || list[0].Online || list[0].State != "pending" {
		t.Fatal("unexpected pending status")
	}
	n := list[0]
	receivingOK[bool](t, f.app, "POST", path+"/"+n.RequestID.String()+"/approve", f.token, map[string]any{"name": "测试卫星", "group": "测试组", "pairing_code": pair, "networks": []string{"10.41.0.0/24"}})
	if reader == nil {
		receivingOK[bool](t, f.app, "POST", "/collection/operations", f.token, domain.OpsInput{Action: "diagnose", Targets: []domain.OpsTarget{{NodeID: n.NodeID, Generation: n.Generation}}})
	}
	batch := domain.CollectionBatch{Devices: []domain.CollectionEdit{{DeviceID: d.DeviceID, Version: d.Version}}, NodeID: &n.NodeID}
	plan := receivingOK[domain.CollectionPlan](t, f.app, "POST", "/collection/devices/preview", f.token, batch)
	if !plan.Ready {
		t.Fatal(plan.Items[0].Block)
	}
	batch.Preview = plan.Preview
	receivingOK[domain.CollectionPlan](t, f.app, "POST", "/collection/devices/apply", f.token, batch)
	d = receivingOK[[]domain.CollectionDevice](t, f.app, "POST", "/collection/devices/query", f.token, map[string]any{"ids": []uuid.UUID{d.DeviceID}})[0]
	if len(d.Runnable) == 0 {
		t.Fatalf("not schedulable %s", d.Block)
	}
	wrong := domain.SatelliteIdentity{NodeID: n.NodeID, Generation: n.Generation, NotAfter: time.Now().Add(time.Hour), Networks: []netip.Prefix{netip.MustParsePrefix("192.0.2.0/24")}}
	if rows, err := app.Polls.Assignments(ctx, wrong); err != nil || len(rows) != 0 {
		t.Fatal("scope failure", err)
	}
	task := requestPoll(t, f, d)
	if rows, err := repository.NewPollRepository(app.DB).Pending(ctx); err != nil || len(rows) > 0 {
		t.Fatal("center claimed satellite task", err)
	}
	if result := waitPoll(t, f, task.ID); result.State != "succeeded" || result.AddressID == nil {
		t.Fatalf("task %s %s", result.State, result.Reason)
	}
	overview := receivingOK[domain.CollectionOverview](t, f.app, "GET", "/collection/overview?view=tasks&node="+n.NodeID.String()+"&device="+d.DeviceID.String()+"&search="+task.ID.String(), f.token, nil)
	if len(overview.Nodes) != 1 || overview.Nodes[0].Runtime == nil || overview.Nodes[0].Runtime.Heap <= 0 || len(overview.Nodes[0].Queue) == 0 || overview.Nodes[0].Durations.Count < 1 || len(overview.Tasks) != 1 || overview.Tasks[0].DurationMS == nil {
		t.Fatal("missing satellite metrics", overview.Nodes, overview.Durations)
	}
	if len(overview.Nodes) != 1 || overview.Nodes[0].Devices != 1 || !overview.Nodes[0].Online || overview.Fresh < 1 || overview.Total != 1 || len(overview.Tasks) != 1 || overview.Tasks[0].ID != task.ID || !overview.Tasks[0].Manual {
		t.Fatal("satellite overview", len(overview.Nodes), overview.Total, overview.Fresh)
	}
	if reader != nil {
		for _, cap := range []domain.Capability{domain.Health, domain.Performance, domain.Alerts, domain.Probe} {
			request := requestCapability(t, f, d, cap)
			if final := waitPoll(t, f, request.ID); final.State != "succeeded" {
				t.Fatalf("%s task %s %s", cap, final.State, final.Reason)
			}
		}
		if f.count(t, "mon_hardware_history", "device_id", d.DeviceID) != 1 || f.count(t, "mon_observed_config", "device_id", d.DeviceID) != 1 || f.count(t, "mon_sample", "device_id", d.DeviceID) != 5 || f.count(t, "mon_fos_event", "device_id", d.DeviceID) == 0 {
			t.Fatal("incomplete remote samples")
		}
		if timescale {
			if f.count(t, "mon_fos_metric", "device_id", d.DeviceID) < 2 {
				t.Fatal("missing device or port history")
			}
			var n int64
			if err := app.DB.Raw("SELECT count(*) FROM mon_fos_metric WHERE device_id=? AND (rx_mbps IS NOT NULL OR rx_rate_raw IS NOT NULL)", d.DeviceID).Scan(&n).Error; err != nil || n == 0 {
				t.Fatal("missing rate readings", err)
			}
		}
	}
	if reader != nil {
		checkAcceptance(t, f, d, acceptance)
	}
	if reader == nil {
		for {
			p := receivingOK[domain.OpsPage](t, f.app, "GET", "/collection/operations", f.token, nil)
			if len(p.Jobs) == 1 && p.Jobs[0].State == "succeeded" && p.Jobs[0].Report.Data().Platform != "" {
				break
			}
			select {
			case <-ctx.Done():
				t.Fatal("diagnostic not acknowledged", p)
			case <-time.After(250 * time.Millisecond):
			}
		}
		caller := wrong
		caller.Networks = []netip.Prefix{netip.MustParsePrefix("10.41.0.0/24")}
		assignments, err := app.Polls.Assignments(ctx, caller)
		if err != nil || len(assignments) == 0 {
			t.Fatal("missing assignment", err)
		}
		var cmd domain.SatelliteCommand
		for _, a := range assignments {
			if a.Capability == domain.Configuration {
				cmd = domain.SatelliteCommand{TaskID: uuid.New(), DeviceID: d.DeviceID, Capability: a.Capability, Fingerprint: a.Fingerprint}
			}
		}
		if _, err = app.Polls.Begin(ctx, wrong, cmd); err == nil {
			t.Fatal("out of scope job")
		}
		job, err := app.Polls.Begin(ctx, caller, cmd)
		if err != nil || len(job.Sealed) != 1 || job.Paths[0].EncryptedPayload != "" {
			t.Fatal("invalid credential delivery", err)
		}
		u := domain.SatelliteUpload{TaskID: cmd.TaskID, Result: satelliteFixtureDriver{}.Collect(ctx, job.Target)}
		if err = app.Polls.Upload(ctx, wrong, u); err == nil {
			t.Fatal("out of scope upload")
		}
		for range 2 {
			if err = app.Polls.Upload(ctx, caller, u); err != nil {
				t.Fatal("lost acknowledgement recovery", err)
			}
		}
		u.Result.Failure = domain.PollAuth
		if err = app.Polls.Upload(ctx, caller, u); err == nil {
			t.Fatal("conflicting duplicate accepted")
		}
	}
	var count int64
	if err = app.DB.Table("ast_equipment_observation").Where("device_id=?", d.DeviceID).Count(&count).Error; err != nil || count != 1 {
		t.Fatal("missing observation", err)
	}
	if !nodes()[0].Online {
		t.Fatal("missing heartbeat")
	}
	if err = app.DB.Exec("UPDATE mon_executor SET last_heartbeat_at=now()-interval '31 seconds' WHERE id=?", n.NodeID).Error; err != nil {
		t.Fatal(err)
	}
	if nodes()[0].Online {
		t.Fatal("stale heartbeat")
	}
	receivingOK[bool](t, f.app, "POST", path+"/"+n.NodeID.String()+"/revoke", f.token, map[string]int64{"generation": n.Generation})
	if len(nodes()) != 0 {
		t.Fatal("revocation failed")
	}

	if reader == nil {
		stopClient()
		<-stopped
		second := client
		second.Reapply = true
		ended := make(chan struct{})
		go func() { defer close(ended); _ = second.Run(ctx) }()
		defer func() { cancel(); <-ended }()
		select {
		case pair = <-code:
		case <-ended:
			t.Fatal("reapplication stopped")
		case <-time.After(5 * time.Second):
			t.Fatal("missing reapplication")
		}
		fresh := nodes()[0]
		if fresh.Generation <= n.Generation || fresh.NodeID != n.NodeID || fresh.KeyFingerprint == n.KeyFingerprint {
			t.Fatal("invalid reapplication identity")
		}
		receivingOK[bool](t, f.app, "POST", path+"/"+fresh.RequestID.String()+"/approve", f.token, map[string]any{"name": "新卫星", "group": "测试组", "pairing_code": pair, "networks": []string{"192.0.2.0/24"}})
		d = receivingOK[[]domain.CollectionDevice](t, f.app, "POST", "/collection/devices/query", f.token, map[string]any{"ids": []uuid.UUID{d.DeviceID}})[0]
		if d.Enabled || len(d.Runnable) > 0 {
			t.Fatal("old assignment restored")
		}
		on := true
		batch.Enabled = &on
		batch.Devices[0].Version = d.Version
		batch.Preview = ""
		plan = receivingOK[domain.CollectionPlan](t, f.app, "POST", "/collection/devices/preview", f.token, batch)
		if plan.Ready || plan.Items[0].Block != "管理地址超出卫星授权网段" {
			t.Fatal("missing network preview", plan.Items[0].Block)
		}
	}
}

type offlineDriver struct {
	satelliteFixtureDriver
	samples chan time.Time
}

func (d offlineDriver) Collect(ctx context.Context, p domain.PollTarget) domain.PollResult {
	r := d.satelliteFixtureDriver.Collect(ctx, p)
	if p.Policy.Capability == domain.Probe {
		select {
		case d.samples <- r.ObservedAt:
		default:
		}
	}
	return r
}

func TestSatelliteOffline(t *testing.T) { satelliteOutage(t, 0) }
func TestCollectionOutage(t *testing.T) {
	if os.Getenv("INFRANEXUS_C14") != "1" {
		t.Skip("requires dedicated C14 environment")
	}
	satelliteOutage(t, 120*time.Second)
}
func satelliteOutage(t *testing.T, duration time.Duration) {
	f, d := pollFixture(t)
	app := f.container
	ctx, cancel := context.WithTimeout(t.Context(), duration+90*time.Second)
	defer cancel()
	trust, cfg, err := satellite.Center(t.TempDir()+"/ca", []string{"127.0.0.1"}, repository.NewSatelliteRepository(app.DB))
	if err != nil {
		t.Fatal(err)
	}
	app.Trust = trust
	addr := "127.0.0.1:0"
	start := func() func() {
		l, err := net.Listen("tcp", addr)
		if err != nil {
			t.Fatal(err)
		}
		addr = l.Addr().String()
		run, stop := context.WithCancel(ctx)
		done := make(chan struct{})
		go func() { defer close(done); satellite.Serve(run, l, cfg, trust, app.Polls, app.Logger) }()
		return func() { stop(); <-done }
	}
	stop := start()
	pair := make(chan string, 1)
	driver := offlineDriver{samples: make(chan time.Time, 512)}
	c := satellite.Client{Directory: t.TempDir() + "/node", Address: addr, Log: app.Logger, Driver: driver, Pair: func(_ uuid.UUID, _ string, code string) error { pair <- code; return nil }}
	launch := func() func() {
		run, halt := context.WithCancel(ctx)
		done := make(chan struct{})
		go func() { defer close(done); _ = c.Run(run) }()
		return func() { halt(); <-done }
	}
	halt := launch()
	defer func() { halt(); stop() }()
	const path = "/collection/satellites"
	var code string
	select {
	case code = <-pair:
	case <-time.After(6 * time.Second):
		t.Fatal("no satellite request")
	}
	node := receivingOK[[]domain.SatelliteNode](t, f.app, "GET", path, f.token, nil)[0]
	receivingOK[bool](t, f.app, "POST", path+"/"+node.RequestID.String()+"/approve", f.token, map[string]any{"name": "断网测试", "group": "测试", "lease_hours": 2, "pairing_code": code, "networks": []string{"10.41.0.0/24"}})
	assign := func(id uuid.UUID) {
		batch := domain.CollectionBatch{Devices: []domain.CollectionEdit{{DeviceID: d.DeviceID, Version: d.Version}}, NodeID: &id}
		plan := receivingOK[domain.CollectionPlan](t, f.app, "POST", "/collection/devices/preview", f.token, batch)
		if !plan.Ready {
			t.Fatal("assignment failed", plan.Items[0].Block)
		}
		batch.Preview = plan.Preview
		receivingOK[domain.CollectionPlan](t, f.app, "POST", "/collection/devices/apply", f.token, batch)
		d = receivingOK[[]domain.CollectionDevice](t, f.app, "POST", "/collection/devices/query", f.token, map[string]any{"ids": []uuid.UUID{d.DeviceID}})[0]
	}
	center := d.NodeID
	if err = app.DB.Exec("UPDATE mon_poll_policy SET interval_seconds=1,version=version+1 WHERE capability='probe'").Error; err != nil {
		t.Fatal(err)
	}
	assign(node.NodeID)
	sample := func() time.Time {
		select {
		case at := <-driver.samples:
			return at
		case <-time.After(10 * time.Second):
			t.Fatal("probe never ran")
			return time.Time{}
		}
	}
	sample()
	stop()
	halt()
	for len(driver.samples) > 0 {
		<-driver.samples
	}
	halt = launch()
	offlineAt := sample()
	expected := []time.Time{offlineAt, sample()}
	if duration > 0 {
		time.Sleep(time.Until(offlineAt.Add(duration / 2)))
		halt()
		halt = launch()
		time.Sleep(time.Until(offlineAt.Add(duration)))
		halt()
		for len(driver.samples) > 0 {
			expected = append(expected, <-driver.samples)
		}
		if len(expected) < 60 {
			t.Fatalf("only %d offline probes", len(expected))
		}
		if receivingOK[[]domain.SatelliteNode](t, f.app, "GET", path, f.token, nil)[0].Online {
			t.Fatal("stale online status")
		}
	}
	reconnected := time.Now()
	stop = start()
	if duration > 0 {
		halt = launch()
		var starts []time.Time
		for {
			starts = nil
			if err := app.DB.Raw("SELECT started_at FROM mon_poll_task WHERE satellite_id=? AND capability='probe' AND started_at BETWEEN ? AND ? AND state='succeeded' ORDER BY started_at", node.NodeID, offlineAt.Add(-500*time.Millisecond), reconnected).Scan(&starts).Error; err != nil {
				t.Fatal(err)
			}
			if len(starts) >= len(expected) || time.Since(reconnected) > 45*time.Second {
				break
			}
			time.Sleep(200 * time.Millisecond)
		}
		t.Logf("C14 outage=%s expected=%d recovered=%d drain=%s", reconnected.Sub(offlineAt), len(expected), len(starts), time.Since(reconnected))
		if len(starts) != len(expected) {
			t.Fatal("offline recovery count")
		}
		for i, at := range expected {
			if delta := at.Sub(starts[i]); delta < -time.Millisecond || delta > 500*time.Millisecond {
				t.Fatal("missing or duplicate offline sample", i)
			}
		}
	}
	until := time.Now().Add(10 * time.Second)
	for {
		var count int64
		if err = app.DB.Table("mon_poll_task").Where("satellite_id=? AND capability='probe' AND started_at BETWEEN ? AND ? AND state='succeeded'", node.NodeID, offlineAt.Add(-time.Second), offlineAt.Add(time.Millisecond)).Count(&count).Error; err != nil {
			t.Fatal(err)
		}
		if count > 0 {
			break
		}
		if time.Now().After(until) {
			t.Fatal("offline sample missing after reconnection")
		}
		time.Sleep(150 * time.Millisecond)
	}
	halt()
	caller := domain.SatelliteIdentity{NodeID: node.NodeID, Generation: node.Generation, LeaseHours: 2, Networks: []netip.Prefix{netip.MustParsePrefix("10.41.0.0/24")}, NotAfter: time.Now().Add(24 * time.Hour)}
	if os.Getenv("INFRANEXUS_REQUIRE_TIMESCALE") == "1" {
		if err := MigrateMetrics(app.DB); err != nil {
			t.Fatal(err)
		}
		svc := passive.New(repository.NewPassiveRepository(app.DB), app.Cipher, app.Logger, true, 72)
		policy := domain.PassivePolicy{Protocol: "syslog", Node: caller.NodeID, Space: "test", Enabled: true, Networks: []string{"10.41.0.0/24"}, Sources: []domain.SourceBinding{{IP: "10.41.0.10", Device: d.DeviceID}}}
		if err := svc.Publish(ctx, uuid.New(), domain.PassiveEdit{Policy: policy}); err != nil {
			t.Fatal(err)
		}
		grants, err := svc.Grants(ctx, caller)
		if err != nil || len(grants) != 1 {
			t.Fatal("grant", err)
		}
		g := grants[0]
		sample := domain.SatelliteUpload{TaskID: uuid.New(), Lease: g.Token, Passive: &domain.PassivePacket{Source: "10.41.0.10", Received: time.Now().UTC(), Sample: domain.PassiveSample{Kind: "log", Version: "syslog", OID: "vendor", Variables: []domain.PassiveVariable{{OID: "transport", Value: "udp", Type: "text"}}}}}
		if err = svc.UploadPassive(ctx, caller, sample); err != nil {
			t.Fatal(err)
		}
		if err = svc.UploadPassive(ctx, caller, sample); err != nil || f.count(t, "mon_passive_record", "device", d.DeviceID) != 1 {
			t.Fatal("duplicate", err)
		}
		other := caller
		other.Generation++
		if svc.UploadPassive(ctx, other, sample) == nil {
			t.Fatal("wrong generation")
		}
		sample.Passive.Source = "10.42.0.10"
		if svc.UploadPassive(ctx, caller, sample) == nil {
			t.Fatal("wrong network")
		}
		sample.Passive.Source = "10.41.0.10"
		sample.Passive.Received = g.Until
		if svc.UploadPassive(ctx, caller, sample) == nil {
			t.Fatal("expired lease")
		}
	}

	rows, err := app.Polls.Assignments(ctx, caller)
	if err != nil || len(rows) == 0 {
		t.Fatal(err)
	}
	a := rows[0]
	lease, err := app.Polls.Lease(ctx, caller, domain.SatelliteCommand{DeviceID: d.DeviceID, Fingerprint: a.Fingerprint, Capability: a.Capability})
	if err != nil || lease.ValidUntil.Sub(lease.IssuedAt) != 2*time.Hour {
		t.Fatal("lease override failed", err)
	}
	at := time.Now().UTC()
	u := domain.SatelliteUpload{TaskID: uuid.New(), Lease: lease.Token, StartedAt: &at, Result: driver.Collect(ctx, lease.Job.Target)}
	forged := u
	forged.Lease += "x"
	if app.Polls.Upload(ctx, caller, forged) == nil {
		t.Fatal("forged lease")
	}
	expired := u
	expired.StartedAt = &lease.ValidUntil
	if app.Polls.Upload(ctx, caller, expired) == nil {
		t.Fatal("expired lease")
	}
	pending := requestPoll(t, f, d)
	assign(center)
	if got := waitPoll(t, f, pending.ID); got.State != "canceled" || got.Reason != "stale" {
		t.Fatal("previous owner retained the slot")
	}
	if app.Polls.Upload(ctx, caller, u) == nil {
		t.Fatal("migration accepted old owner")
	}
	h := domain.Heartbeat{Time: time.Now(), Sequence: time.Now().UnixNano(), BootID: uuid.New(), Gaps: []domain.CollectionGap{{ID: uuid.New(), TaskID: u.TaskID, Capability: domain.Performance, Reason: "disk_reserve", ObservedAt: time.Now()}}}
	for range 2 {
		h.Sequence++
		if err = trust.Heartbeat(ctx, caller, h); err != nil {
			t.Fatal(err)
		}
	}
	node = receivingOK[[]domain.SatelliteNode](t, f.app, "GET", path, f.token, nil)[0]
	if node.GapCount != 1 || len(node.RecentGaps.Data()) != 1 || node.RecentGaps.Data()[0].TaskID != u.TaskID {
		t.Fatal("gap history unavailable")
	}
}
