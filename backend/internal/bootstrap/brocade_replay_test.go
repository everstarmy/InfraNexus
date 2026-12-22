package bootstrap

import (
	"encoding/json"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"gorm.io/gorm"
	"infranexus/internal/config"
	"infranexus/internal/core/logger"
	"infranexus/internal/core/response"
	"infranexus/internal/domain"
	"infranexus/internal/repository"
	"infranexus/internal/service/brocade"
	"infranexus/internal/testdb"
)

// Run only with a disposable test database. Captures are deliberately external.
func TestBrocadeCapture(t *testing.T) {
	base := os.Getenv("FOS_CAPTURE_ROOT")
	if base == "" {
		t.Skip("set FOS_CAPTURE_ROOT to the spider export root")
	}
	for _, tc := range []struct {
		path, later, model, firmware        string
		ports, stats, zones, events, online int
	}{
		{"output-g620-full/g620-01", "output-g620-session/g620-01", "g620", "v9.1.1d2", 64, 61, 200, 510, 10},
		{"output-6510/brocade-6510-01", "output-6510-session/brocade-6510-01", "6510", "v8.2.3e2", 48, 48, 199, 1024, 2},
	} {
		t.Run(tc.model, func(t *testing.T) {
			root, err := os.OpenRoot(filepath.Join(base, tc.path))
			if err != nil {
				t.Fatal("missing capture directory")
			}
			defer root.Close()
			reader, at, err := repository.OpenFOSCapture(root.FS(), time.FixedZone("CST", 8*3600))
			if err != nil {
				t.Fatal(err)
			}
			body, err := reader.ReadFOS(t.Context(), "/rest/running/brocade-chassis/chassis", 0)
			var chassis struct {
				Serial string `json:"serial-number"`
			}
			if err != nil || json.Unmarshal(body, &chassis) != nil || chassis.Serial == "" {
				t.Fatal("missing initial identity")
			}
			snap, err := brocade.Collect(t.Context(), reader, at, chassis.Serial)
			if err != nil {
				t.Fatal(err)
			}
			obs := snap.Observation
			if len(snap.Events) != tc.events || snap.StatisticsPorts != tc.stats || obs.Alerts != nil || obs.SystemInfo["model"] != tc.model || obs.Firmware != tc.firmware {
				t.Fatal("unexpected snapshot or historical event count")
			}
			f := newReceivingFixture(t, 1)
			receiveLedgerDevices(t, ledgerCategoryReceivingPlan(t, f, "fc_switch", tc.model), "OFFLINE-TEST-01")
			rows := receivingOK[response.PageData[domain.AssetDevice]](t, f.app, "GET", "/assets/devices?category=fc_switch", f.token, nil)
			if len(rows.Items) != 1 {
				t.Fatal("expected one isolated test switch")
			}
			path := "/assets/devices/" + rows.Items[0].ID.String()
			receivingOK[struct{}](t, f.app, "POST", path+"/observations", f.token, obs)
			if res := receivingRequest(t, f.app, "POST", path+"/observations", f.token, uuid.NewString(), obs); res.Status != 409 {
				t.Fatalf("duplicate returned %d", res.Status)
			}
			detail := receivingOK[struct {
				Panel       []domain.PanelSample         `json:"panel_samples"`
				Observation *domain.EquipmentObservation `json:"observation"`
			}](t, f.app, "GET", path, f.token, nil)
			got := detail.Observation
			if got == nil || got.LogicalConfig == nil || got.Metrics == nil || got.Firmware != tc.firmware || !got.ObservedAt.Equal(at) {
				t.Fatal("incomplete observation after round trip")
			}
			verifyPanelReadings(t, reader, got, tc.ports)
			counts := map[string]int{}
			byFID := map[int]int{}
			for _, o := range *got.LogicalConfig {
				counts[o.Kind]++
				if o.Kind == "port" && o.FID != nil {
					byFID[*o.FID]++
				}
				if (tc.model == "6510") != (o.FID == nil) {
					t.Fatal("unexpected FID")
				}
			}
			if counts["port"] != tc.ports || counts["zone"] != tc.zones || counts["endpoint"] != 73 {
				t.Fatalf("unexpected object counts: %v", counts)
			}
			if tc.model == "g620" && (byFID[100] != 1 || byFID[110] != 2 || byFID[128] != 61) {
				t.Fatalf("ports per FID: %v", byFID)
			}
			online := -1
			for _, m := range *got.Metrics {
				if m.Key == "online_ports" {
					online = int(m.Value)
				}
			}
			if online != tc.online {
				t.Fatalf("online ports %d, want %d", online, tc.online)
			}
			// The later session must be from the same physical switch. A delayed
			// retry of the older batch must not replace the newly stored state.
			next, err := os.OpenRoot(filepath.Join(base, tc.later))
			if err != nil {
				t.Fatal("missing second capture directory")
			}
			defer next.Close()
			second, when, err := repository.OpenFOSCapture(next.FS(), time.FixedZone("CST", 8*3600))
			if err != nil || !when.After(at) {
				t.Fatal("invalid second capture time")
			}
			update, err := brocade.Collect(t.Context(), second, when, chassis.Serial)
			if err != nil {
				t.Fatal(err)
			}
			receivingOK[struct{}](t, f.app, "POST", path+"/observations", f.token, update.Observation)
			if res := receivingRequest(t, f.app, "POST", path+"/observations", f.token, uuid.NewString(), obs); res.Status != 409 {
				t.Fatalf("stale batch returned %d", res.Status)
			}
			latest := receivingOK[struct {
				Observation *domain.EquipmentObservation `json:"observation"`
			}](t, f.app, "GET", path, f.token, nil)
			if latest.Observation == nil || !latest.Observation.ObservedAt.Equal(when) {
				t.Fatal("older observation replaced current snapshot")
			}

		})
	}
}

// Exercise the same task API, scheduler, version checks and ledger transaction
// as the center worker. Only the capture reader is substituted for transport.
func TestScheduledBrocadeCapture(t *testing.T) {
	base := os.Getenv("FOS_CAPTURE_ROOT")
	if base == "" {
		t.Skip("external FOS capture root required")
	}
	for _, tc := range []struct{ dir, firmware, ports string }{
		{"output-g620-full/g620-01", "v9.1.1d2", "64"},
		{"output-6510/brocade-6510-01", "v8.2.3e2", "48"},
	} {
		t.Run(tc.firmware, func(t *testing.T) {
			root, err := os.OpenRoot(filepath.Join(base, tc.dir))
			if err != nil {
				t.Fatal("capture unavailable")
			}
			t.Cleanup(func() { _ = root.Close() })
			reader, at, err := repository.OpenFOSCapture(root.FS(), time.FixedZone("CST", 8*3600))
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
			f, d := pollFixture(t, chassis.Serial)
			driver := brocade.NewReplayDriver(d.DeviceID, reader, at)
			wrong := domain.PollTarget{Device: d, Serial: "not-the-captured-device", Policy: domain.PollPolicy{Capability: domain.Configuration}}
			if driver.Collect(t.Context(), wrong).Failure != domain.PollIdentity {
				t.Fatal("accepted mismatched chassis")
			}
			acceptance := &acceptanceDriver{PollDriver: driver}
			runPollDriver(t, f, acceptance)
			for _, cap := range []domain.Capability{domain.Configuration, domain.Health, domain.Performance, domain.Alerts, domain.Probe} {
				r := requestCapability(t, f, d, cap)
				final := waitPoll(t, f, r.ID)
				if final.State != "succeeded" && final.Reason != "older_observation" {
					t.Fatalf("%s task %s: %s", cap, final.State, final.Reason)
				}
			}
			if f.count(t, "mon_hardware_history", "device_id", d.DeviceID) != 1 || f.count(t, "mon_observed_config", "device_id", d.DeviceID) != 1 || f.count(t, "mon_sample", "device_id", d.DeviceID) != 5 || f.count(t, "mon_fos_event", "device_id", d.DeviceID) == 0 {
				t.Fatal("missing per-capability samples or logs")
			}
			path := "/assets/devices/" + d.DeviceID.String()
			detail := receivingOK[struct {
				Panel       []domain.PanelSample         `json:"panel_samples"`
				Observation *domain.EquipmentObservation `json:"observation"`
			}](t, f.app, "GET", path, f.token, nil)
			obs := detail.Observation
			if len(detail.Panel) != 3 {
				t.Fatal("missing batch or probe evidence", len(detail.Panel))
			}
			if obs == nil || obs.Firmware != tc.firmware || obs.SystemInfo["ports"] != tc.ports || !obs.ObservedAt.Equal(at) || obs.LogicalConfig == nil || obs.Metrics == nil || obs.Alerts != nil {
				t.Fatal("incomplete scheduled observation")
			}
			expectedPorts, err := strconv.Atoi(tc.ports)
			if err != nil {
				t.Fatal(err)
			}
			verifyPanelReadings(t, reader, obs, expectedPorts)
			for _, batch := range detail.Panel {
				if batch.TaskID == uuid.Nil || batch.State != "succeeded" || batch.Capability != domain.Probe && !batch.At.Equal(obs.SampleTimes[batch.Capability]) {
					t.Fatal("batch and observation disagree")
				}
			}
			if len(obs.SampleTimes) != 3 {
				t.Fatal("missing panel sample times")
			}
			again := requestPoll(t, f, d)
			if got := waitPoll(t, f, again.ID); got.State != "canceled" || got.Reason != "older_observation" {
				t.Fatal("duplicate capture overwrote ledger")
			}
			checkAcceptance(t, f, d, acceptance)
		})
	}
}

// Compare the HTTP detail against independent fields from the captured GETs.
// Never include captured identifiers or values in a failure.
func verifyPanelReadings(t *testing.T, reader domain.FOSReader, got *domain.EquipmentObservation, ports int) {
	t.Helper()
	read := func(path string, fid int) []map[string]any {
		body, err := reader.ReadFOS(t.Context(), "/rest/running/brocade-"+path, fid)
		var rows []map[string]any
		if err != nil || json.Unmarshal(body, &rows) != nil {
			t.Fatal("cannot read source", path)
		}
		return rows
	}
	if got.SystemInfo["blade.0.ports"] != strconv.Itoa(ports) {
		t.Fatal("blade inventory mismatch")
	}
	fids := []int{0}
	if ports == 64 {
		fids = []int{100, 110, 128}
	}
	found := map[string]domain.LogicalObject{}
	for _, o := range *got.LogicalConfig {
		if o.Kind == "port" {
			found[o.Name] = o
		}
	}
	licensed := 0
	for _, fid := range fids {
		for _, row := range read("interface/fibrechannel", fid) {
			o, ok := found[row["name"].(string)]
			if !ok || fid != 0 && (o.FID == nil || *o.FID != fid) {
				t.Fatal("wrong port or scope")
			}
			delete(found, o.Name)
			for _, key := range []string{"index", "default-index", "physical-state", "pod-license-status", "pod-license-state", "port-type-string", "trunk-port-enabled", "wwn"} {
				field := key
				if key == "wwn" {
					field = "wwpn"
				}
				value, present := row[key]
				actual, exists := o.Attributes[field]
				if exists != present || exists && actual != strings.ToLower(fmt.Sprint(value)) {
					t.Fatal("port mismatch", key)
				}
			}
			if speed, ok := row["speed"].(float64); ok && o.Attributes["speed"] != strconv.FormatFloat(speed/1e9, 'f', -1, 64) {
				t.Fatal("incorrect Gbit/s conversion")
			}
			if row["pod-license-status"] == true {
				licensed++
			}
		}
	}
	if len(found) != 0 || licensed != 48 {
		t.Fatal("unexpected POD inventory")
	}
	readings := map[[2]string]float64{}
	for _, m := range *got.Metrics {
		readings[[2]string{m.Subject, m.Key}] = m.Value
	}
	for path, fields := range map[string]map[string]string{"media/media-rdp": {"rx-power": "fos_rx_power_raw", "tx-power": "fos_tx_power_raw"}, "interface/fibrechannel-statistics": {"in-crc-errors": "port_crc_errors"}} {
		for _, row := range read(path, 0) {
			port := strings.TrimPrefix(row["name"].(string), "fc/")
			for raw, key := range fields {
				value, present := row[raw].(float64)
				actual, exists := readings[[2]string{port, key}]
				if present != exists || actual != value {
					t.Fatal("metric mismatch", key)
				}
			}
		}
	}
}

func TestPanelMigration(t *testing.T) {
	db, err := gorm.Open(testdb.Dialector(t), &gorm.Config{Logger: logger.NewGORM(slog.Default(), config.SQLLogConfig{Level: "silent"}, "postgres")})
	if err != nil {
		t.Fatal(err)
	}
	migrateTestDatabaseThrough(t, db, "20261220_v64_operations")
	if err = db.Exec("CREATE TABLE mon_panel_probe(blocker integer)").Error; err != nil {
		t.Fatal(err)
	}
	if Migrate(db) == nil {
		t.Fatal("expected conflict")
	}
	if err = db.Exec("DROP TABLE mon_panel_probe").Error; err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err = Migrate(db); err != nil {
			t.Fatal(err)
		}
	}
	if !db.Migrator().HasIndex("mon_poll_task", "mon_panel_probe") {
		t.Fatal("probe index missing")
	}
}

func TestPanelProbeHistory(t *testing.T) {
	f, d := pollFixture(t)
	ctx := t.Context()
	db := f.container.DB
	polls := repository.NewPollRepository(db)
	if len(d.AddressIDs) == 0 {
		t.Fatal("missing fixture address")
	}
	write := func(start time.Time, state string) uuid.UUID {
		task := domain.PollRecord{ID: uuid.New(), DeviceID: d.DeviceID, EndpointID: d.EndpointID, Version: d.Version, Capability: domain.Probe, QueuedAt: start, StartedAt: &start, Deadline: time.Now().Add(time.Minute)}
		if err := polls.Start(ctx, task); err != nil {
			t.Fatal(err)
		}
		task.State = state
		if state == "succeeded" {
			task.AddressID = &d.AddressIDs[0]
		} else {
			task.Reason = "network"
		}
		if err := polls.End(ctx, task, domain.PollResult{ObservedAt: start}); err != nil {
			t.Fatal(err)
		}
		return task.ID
	}
	check := func(id uuid.UUID, state string) {
		got := receivingOK[struct {
			Panel []domain.PanelSample `json:"panel_samples"`
		}](t, f.app, "GET", "/assets/devices/"+d.DeviceID.String(), f.token, nil)
		if state == "" {
			if len(got.Panel) != 0 {
				t.Fatal("superseded binding still visible")
			}
			return
		}
		if len(got.Panel) != 1 || got.Panel[0].TaskID != id || got.Panel[0].State != state || (got.Panel[0].Priority != nil) != (state == "succeeded") {
			t.Fatal("incorrect probe evidence", state)
		}
	}
	now := time.Now().UTC()
	check(write(now.Add(-3*time.Second), "failed"), "failed")
	recovered := write(now, "succeeded")
	check(recovered, "succeeded")
	write(now.Add(-time.Second), "failed")
	check(recovered, "succeeded")
	if err := db.Exec("UPDATE mon_endpoint SET version=version+1 WHERE id=?", d.EndpointID).Error; err != nil {
		t.Fatal(err)
	}
	check(uuid.Nil, "")
}
