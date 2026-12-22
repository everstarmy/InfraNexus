package bootstrap

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"math/big"
	"net"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"

	"infranexus/internal/devicemock"
	"infranexus/internal/domain"
	"infranexus/internal/repository"
	"infranexus/internal/service/brocade"
	"infranexus/internal/service/expansion"
	"infranexus/internal/service/satellite"
)

func TestAutomaticHTTPS(t *testing.T) { automaticHTTPS(t, false) }
func TestSatelliteHTTPS(t *testing.T) { automaticHTTPS(t, true) }
func automaticHTTPS(t *testing.T, remote bool) {
	for _, tc := range []struct{ name, env, path, adapter, kind string }{
		{"h3c", "R4900_CAPTURE_ROOT", "", expansion.Redfish, "memory"},
		{"dorado", "DORADO_CAPTURE_ROOT", "", expansion.OceanStor, "controller"},
		{"g620", "FOS_CAPTURE_ROOT", "output-g620-full/g620-01", "brocade.fos", "optical_module"},
		{"6510", "FOS_CAPTURE_ROOT", "output-6510/brocade-6510-01", "brocade.fos", "optical_module"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			base := os.Getenv(tc.env)
			if base == "" {
				t.Skip("external capture required")
			}
			root, err := os.OpenRoot(filepath.Join(base, tc.path))
			if err != nil {
				t.Fatal("missing capture")
			}
			t.Cleanup(func() { root.Close() })
			var serial string
			var expected *expansion.Capture
			if tc.adapter == "brocade.fos" {
				reader, _, err := repository.OpenFOSCapture(root.FS(), time.FixedZone("CST", 8*3600))
				if err != nil {
					t.Fatal("capture")
				}
				body, err := reader.ReadFOS(t.Context(), "/rest/running/brocade-chassis/chassis", 0)
				var chassis struct {
					Serial string `json:"serial-number"`
				}
				if err != nil || json.Unmarshal(body, &chassis) != nil || chassis.Serial == "" {
					t.Fatal("identity")
				}
				serial = chassis.Serial
			} else {
				expected, err = expansion.Open(t.Context(), root.FS(), tc.adapter)
				if err != nil {
					t.Fatal("capture")
				}
				serial = expected.Serial
			}
			mock, err := devicemock.New(root.FS(), tc.adapter, "reader", "test-only")
			if err != nil {
				t.Fatal("mock setup")
			}
			srv := httptest.NewUnstartedServer(mock)
			pub, key, err := ed25519.GenerateKey(rand.Reader)
			if err != nil {
				t.Fatal(err)
			}
			cert := &x509.Certificate{SerialNumber: big.NewInt(1), NotBefore: time.Now().Add(-time.Minute), NotAfter: time.Now().Add(25 * time.Hour), KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}, IPAddresses: []net.IP{net.ParseIP("10.41.0.11")}}
			der, err := x509.CreateCertificate(rand.Reader, cert, cert, pub, key)
			if err != nil {
				t.Fatal(err)
			}
			srv.TLS = &tls.Config{Certificates: []tls.Certificate{{Certificate: [][]byte{der}, PrivateKey: key}}}
			srv.StartTLS()
			t.Cleanup(srv.Close)
			roots := x509.NewCertPool()
			roots.AddCert(srv.Certificate())
			timescale := os.Getenv("INFRANEXUS_REQUIRE_TIMESCALE") == "1"
			if timescale {
				t.Setenv("INFRANEXUS_TEST_METRIC_API", "1")
			}
			f, d := mountedPollFixture(t, tc.kind, true, serial)
			if timescale {
				if err := MigrateMetrics(f.container.DB); err != nil {
					t.Fatal(err)
				}
			}
			var primaryFailures atomic.Int32
			dial := func(ctx context.Context, network, addr string) (net.Conn, error) {
				expectedAddr := "10.41.0.10:443"
				if tc.adapter == expansion.OceanStor {
					expectedAddr = "10.41.0.10:8088"
				}
				if addr == expectedAddr {
					primaryFailures.Add(1)
					return nil, net.ErrClosed
				}
				if addr != "10.41.0.11"+expectedAddr[len("10.41.0.10"):] {
					return nil, net.ErrClosed
				}
				return (&net.Dialer{}).DialContext(ctx, "tcp", srv.Listener.Addr().String())
			}
			driver, err := brocade.NewRoutedDriver(repository.NewFOSPaths(f.container.DB), f.container.Cipher, []string{"10.41.0.0/24"}, roots, f.container.Logger, dial)
			if err != nil {
				t.Fatal(err)
			}
			if d.Adapter != tc.adapter {
				t.Fatal("adapter")
			}
			// The public DTO intentionally excludes the credential kind.
			saved, err := repository.NewCollectionControlRepository(f.container.DB).Devices(t.Context(), []uuid.UUID{d.DeviceID})
			if err != nil || len(saved) != 1 {
				t.Fatal("saved binding")
			}
			if result := driver.Collect(t.Context(), domain.PollTarget{Device: saved[0], Serial: "identity-mismatch", Policy: domain.PollPolicy{Capability: domain.Probe}}); result.Failure != domain.PollIdentity {
				t.Fatal("expected identity rejection, got", result.Failure)
			}
			primaryFailures.Store(0)
			want := 5
			if tc.adapter == expansion.Redfish {
				want = 4
			}
			duration := time.Duration(0)
			if raw := os.Getenv("INFRANEXUS_SATELLITE_SECONDS"); remote && raw != "" {
				seconds, e := strconv.Atoi(raw)
				if e != nil || seconds < 30 || seconds > 86400 {
					t.Fatal("invalid soak duration")
				}
				duration = time.Duration(seconds) * time.Second
				for _, c := range []domain.Capability{domain.Probe, domain.Health, domain.Configuration, domain.Performance, domain.Alerts} {
					if driver.Supports(saved[0], c) {
						receivingOK[bool](t, f.app, "PUT", "/collection/policies", f.token, domain.PollPolicy{Scope: d.DeviceID.String(), Capability: c, Enabled: true, IntervalSeconds: 10, TimeoutSeconds: 30})
					}
				}
			}
			var outage func()
			if remote {
				d, outage = startHTTPSNode(t, &f, d, satellite.Client{DeviceRoots: roots, DeviceDial: dial})
			} else {
				runPollDriver(t, f, driver)
			}
			start := time.Now()
			until := start.Add(duration + 65*time.Second)
			// Keep the test operator session independent of the satellite lease.
			// Re-authenticate through the normal API before using the terminal
			// evidence endpoints, including the recovery closure.
			var points []soakPoint
			interval := time.Minute
			if duration <= 5*time.Minute {
				interval = 5 * time.Second
			}
			sampledEnd := false
			nextCheck := start.Add(time.Minute)
			if duration > 0 {
				nextCheck = start
			}
			for {
				if duration > 0 && time.Now().Before(nextCheck) && time.Since(start) < duration {
					time.Sleep(min(time.Until(nextCheck), time.Until(start.Add(duration))))
					continue
				}
				var tasks []struct {
					Capability, State, Reason string
					Runs                      int
					Longest                   float64
				}
				if err = f.container.DB.Raw("SELECT capability,state,reason,count(*) runs,coalesce(max(extract(epoch from (started_at-prev))),0) longest FROM (SELECT capability,state,reason,started_at,lag(started_at) OVER(PARTITION BY capability ORDER BY started_at) prev FROM mon_poll_task WHERE device_id=? AND actor_id IS NULL AND state IN ('succeeded','failed','expired') AND ((? AND satellite_id=?) OR (NOT ? AND satellite_id IS NULL))) x GROUP BY capability,state,reason ORDER BY capability", d.DeviceID, remote, d.NodeID, remote).Scan(&tasks).Error; err != nil {
					t.Fatal("query")
				}
				for _, r := range tasks {
					if r.State != "succeeded" {
						t.Fatal(r)
					}
				}
				reads, in, out := mock.Stats()
				if duration > 0 && !sampledEnd && (!time.Now().Before(nextCheck) || time.Since(start) >= duration) {
					sampledEnd = time.Since(start) >= duration
					var runs int
					for _, task := range tasks {
						runs += task.Runs
					}
					points = append(points, measureSoak(t, f.container.DB, d.NodeID, start, runs, int(reads), int(out)))
					if os.Getenv("INFRANEXUS_SOAK_DEDICATED") == "1" && points[len(points)-1].DBBytes > 4<<30 {
						t.Fatal("database exceeded soak budget")
					}
					nextCheck = time.Now().Add(interval)
				}
				if len(tasks) == want && time.Since(start) >= duration && reads >= want && in == out && in >= want {
					if remote {
						if duration > 0 {
							f.token = adminToken(t, f.app)
						}
						nodes := receivingOK[[]domain.SatelliteNode](t, f.app, "GET", "/collection/satellites", f.token, nil)
						if len(nodes) != 1 || !nodes[0].Online || nodes[0].NodeID != d.NodeID || nodes[0].LeaseUntil == nil || nodes[0].GapCount != 0 {
							t.Fatal("satellite heartbeat, lease or gaps")
						}
						if duration > 0 {
							for _, r := range tasks {
								if r.Runs < int(duration/(10*time.Second))-1 || r.Longest > 20 {
									t.Fatal("schedule gaps", r)
								}
							}
							if nodes[0].QueueDepth != 0 {
								t.Fatal("backlog", nodes[0].QueueDepth)
							}
							verifySoak(t, points)
							t.Log("cycles", tasks, "reads", reads, "sessions", out)
						}
					}
					break
				}
				if time.Now().After(until) {
					t.Fatal("automatic tasks", tasks, reads, in, out)
				}
				time.Sleep(350 * time.Millisecond)
			}
			if remote && os.Getenv("INFRANEXUS_HTTPS_RECOVERY") == "1" {
				if duration == 0 || !timescale {
					t.Fatal("recovery requires soak and Timescale")
				}
				outage()
			}
			detail := receivingOK[struct {
				Attempts    []domain.AutomaticAttempt    `json:"automatic_attempts"`
				Observation *domain.EquipmentObservation `json:"observation"`
			}](t, f.app, "GET", "/assets/devices/"+d.DeviceID.String(), f.token, nil)
			if len(detail.Attempts) != want {
				t.Fatal("missing scheduled results", len(detail.Attempts))
			}
			if primaryFailures.Load() == 0 {
				t.Fatal("primary address bypassed")
			}
			for _, a := range detail.Attempts {
				if a.Priority == nil || *a.Priority != 2 || a.State != "succeeded" {
					t.Fatal("missing failover evidence", a.Capability)
				}
			}
			obs := detail.Observation
			if obs == nil || len(obs.SampleTimes) < 3 || obs.Metrics == nil || obs.LogicalConfig == nil || obs.Firmware == "" {
				t.Fatal("detail missing")
			}
			if timescale {
				repo := repository.NewMetricRepository(f.container.DB)
				if err := repo.Refresh(t.Context()); err != nil {
					t.Fatal("refresh", err)
				}
				var checked int
				for _, m := range *obs.Metrics {
					if m.Key != "online_ports" && m.Key != "system_power" && m.Key != "pool_free_bytes" && m.Key != "inlet_temperature" && m.Key != "temperature" && m.Key != "fan_speed" {
						continue
					}
					q := url.Values{"subject": {m.Subject}, "key": {m.Key}, "from": {time.Now().Add(-time.Hour).UTC().Format(time.RFC3339)}, "to": {time.Now().UTC().Add(time.Second).Format(time.RFC3339Nano)}}
					series := receivingOK[domain.MetricSeries](t, f.app, "GET", "/collection/metrics/"+d.DeviceID.String()+"?"+q.Encode(), f.token, nil)
					if !series.Enabled || len(series.Points) == 0 || series.Points[len(series.Points)-1].Value == nil || *series.Points[len(series.Points)-1].Value != m.Value {
						t.Fatal("missing trend", m.Key)
					}
					checked++
				}
				if checked == 0 {
					t.Fatal("no history series checked")
				}
				t.Log("history series checked", checked)
			}
			if expected != nil && (len(*obs.Metrics) != len(*expected.Observation.Metrics) || len(*obs.LogicalConfig) != len(*expected.Observation.LogicalConfig)) {
				t.Fatal("incomplete data")
			}
			if f.count(t, "mon_observed_config", "device_id", d.DeviceID) != 1 {
				t.Fatal("configuration history")
			}
		})
	}
}

func startHTTPSNode(t *testing.T, f *mountFixture, d domain.CollectionDevice, client satellite.Client) (domain.CollectionDevice, func()) {
	t.Helper()
	ctx, cancel := context.WithCancel(t.Context())
	t.Cleanup(cancel)
	app := f.container
	trust, cfg, err := satellite.Center(t.TempDir()+"/private", []string{"127.0.0.1"}, repository.NewSatelliteRepository(app.DB))
	if err != nil {
		t.Fatal(err)
	}
	app.Trust = trust
	ops, err := satellite.NewOperations(repository.NewOpsRepository(app.DB), "")
	if err != nil {
		t.Fatal(err)
	}
	client.Address = "127.0.0.1:0"
	launchServer := func() func() {
		l, err := net.Listen("tcp", client.Address)
		if err != nil {
			t.Fatal(err)
		}
		if client.Address == "127.0.0.1:0" {
			client.Address = l.Addr().String()
		}
		life, stop := context.WithCancel(ctx)
		done := make(chan struct{})
		go func() { defer close(done); satellite.ServeOps(life, l, cfg, trust, app.Polls, app.Logger, ops) }()
		return func() { stop(); <-done }
	}
	stopServer := launchServer()
	code := make(chan string, 1)
	client.Directory = t.TempDir() + "/node"
	client.Log = app.Logger
	client.Pair = func(_ uuid.UUID, _ string, c string) error {
		select {
		case code <- c:
			return nil
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	launchClient := func() (func(), chan struct{}) {
		life, stop := context.WithCancel(ctx)
		done := make(chan struct{})
		go func() { defer close(done); _ = client.Run(life) }()
		return func() { stop(); <-done }, done
	}
	halt, stopped := launchClient()
	t.Cleanup(func() { cancel(); halt(); stopServer() })
	var pair string
	select {
	case pair = <-code:
	case <-stopped:
		t.Fatal("satellite stopped")
	case <-time.After(10 * time.Second):
		t.Fatal("no pairing")
	}
	const path = "/collection/satellites"
	list := receivingOK[[]domain.SatelliteNode](t, f.app, "GET", path, f.token, nil)
	if len(list) != 1 || list[0].State != "pending" || list[0].Online {
		t.Fatal("pending enrollment")
	}
	n := list[0]
	receivingOK[bool](t, f.app, "POST", path+"/"+n.RequestID.String()+"/approve", f.token, map[string]any{"name": "HTTPS 卫星", "group": "联验", "pairing_code": pair, "networks": []string{"10.41.0.0/24"}})
	batch := domain.CollectionBatch{Devices: []domain.CollectionEdit{{DeviceID: d.DeviceID, Version: d.Version}}, NodeID: &n.NodeID}
	plan := receivingOK[domain.CollectionPlan](t, f.app, "POST", "/collection/devices/preview", f.token, batch)
	if !plan.Ready {
		t.Fatal("assignment blocked")
	}
	batch.Preview = plan.Preview
	receivingOK[domain.CollectionPlan](t, f.app, "POST", "/collection/devices/apply", f.token, batch)
	row := receivingOK[[]domain.CollectionDevice](t, f.app, "POST", "/collection/devices/query", f.token, map[string]any{"ids": []uuid.UUID{d.DeviceID}})[0]
	if row.NodeID != n.NodeID || len(row.Runnable) == 0 {
		t.Fatal("satellite not ready")
	}
	return row, func() {
		stopServer()
		start := time.Now()
		time.Sleep(17 * time.Second)
		halt()
		restart := time.Now()
		halt, _ = launchClient()
		time.Sleep(18 * time.Second)
		if receivingOK[[]domain.SatelliteNode](t, f.app, "GET", path, f.token, nil)[0].Online {
			t.Fatal("node still online during outage")
		}
		end := time.Now()
		table := "mon_gauge_metric"
		if row.Adapter == "brocade.fos" {
			table = "mon_fos_metric"
		}
		type counts struct{ Before, After, Complete, Live, Rejected int }
		status := func() counts {
			var got counts
			err := app.DB.Raw(`SELECT count(*) FILTER(WHERE started_at<?) AS before,
 count(*) FILTER(WHERE started_at>=? AND started_at<?) AS after,
 count(*) FILTER(WHERE started_at<? AND EXISTS(SELECT 1 FROM `+table+` m WHERE m.device_id=t.device_id AND m.task_id=t.id)) AS complete,
 count(*) FILTER(WHERE started_at>=? AND state='succeeded') AS live,
 count(*) FILTER(WHERE state IN ('failed','expired')) rejected
 FROM mon_poll_task t WHERE satellite_id=? AND device_id=? AND actor_id IS NULL AND capability='performance' AND started_at>=?`, restart, restart, end, end, end, row.NodeID, row.DeviceID, start).Scan(&got).Error
			if err != nil {
				t.Fatal("recovery query")
			}
			return got
		}
		if status() != (counts{}) {
			t.Fatal("offline results reached center")
		}
		stopServer = launchServer()
		for {
			got := status()
			node := receivingOK[[]domain.SatelliteNode](t, f.app, "GET", path, f.token, nil)[0]
			if got.Before > 0 && got.After > 0 && got.Complete == got.Before+got.After && got.Live > 0 && got.Rejected == 0 && node.Online && node.QueueDepth == 0 && node.LastHeartbeatAt != nil && node.LastHeartbeatAt.After(end) {
				t.Log("recovered performance before/after restart", got.Before, got.After, "elapsed", time.Since(end))
				break
			}
			if time.Since(end) > 55*time.Second {
				t.Fatal("recovery timeout", got, node.Online, node.QueueDepth)
			}
			time.Sleep(500 * time.Millisecond)
		}
	}
}
