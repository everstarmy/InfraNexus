package expansion

import (
	"context"
	"os"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/google/uuid"
	"infranexus/internal/domain"
)

func TestEquipmentExports(t *testing.T) {
	for _, tc := range []struct {
		adapter, env, category string
		counts                 map[string]int
	}{
		{Redfish, "R4900_CAPTURE_ROOT", "server", map[string]int{"cpu": 2, "memory": 8, "disk": 4, "raid": 1, "raid_volume": 2, "fan": 12, "power-supply": 2, "nic": 3, "ethernet_port": 8, "temperature": 33}},
		{OceanStor, "DORADO_CAPTURE_ROOT", "storage", map[string]int{"controller": 4, "disk": 66, "fc_port": 32, "pool": 1, "host": 60, "host_group": 4, "lun_group": 4, "volume": 12, "mapping": 4, "active_alarm": 0}},
	} {
		t.Run(tc.category, func(t *testing.T) {
			dir := os.Getenv(tc.env)
			if dir == "" {
				t.Skip("external fixture required")
			}
			root, err := os.OpenRoot(dir)
			if err != nil {
				t.Fatal("fixture unavailable")
			}
			defer root.Close()
			c, err := Open(t.Context(), root.FS(), tc.adapter)
			if err != nil {
				t.Fatal(err)
			}
			for k, n := range tc.counts {
				if v, ok := c.Counts[k]; !ok || v != n {
					t.Fatal(k, v)
				}
			}
			if tc.adapter == OceanStor {
				if c.History == nil || c.History.Events != 48166 || c.History.Pages != 193 || len(c.RawIndicators) != 1955 || !c.RelationsAt.Before(c.Observation.ObservedAt) {
					t.Fatal("history boundaries")
				}
				if c.Observation.Alerts == nil || len(*c.Observation.Alerts) != 0 {
					t.Fatal("history treated as active")
				}
			} else if c.Observation.SystemInfo["memory_gib"] != "512" || c.Observation.SystemInfo["hba_wwpn"] != "unknown" || len(*c.Observation.Metrics) != 46 {
				t.Fatal("memory, sensors or HBA evidence")
			}
			id := uuid.New()
			driver := NewReplayDriver(id, c)
			target := domain.PollTarget{Device: domain.CollectionDevice{DeviceID: id, Category: tc.category, Adapter: tc.adapter, ValidationLevel: "replay"}, Serial: c.Serial}
			for _, cap := range []domain.Capability{domain.Configuration, domain.Health, domain.Performance, domain.Probe} {
				target.Policy.Capability = cap
				result := driver.Collect(t.Context(), target)
				if result.Failure != "" || result.ObservedAt.IsZero() || result.CompleteConfiguration != (cap == domain.Configuration) || (result.Hardware != nil) != (cap == domain.Health) {
					t.Fatal(cap)
				}
			}
			target.Serial = "wrong"
			if driver.Collect(t.Context(), target).Failure != domain.PollIdentity {
				t.Fatal("foreign system accepted")
			}
			ctx, cancel := context.WithCancel(t.Context())
			cancel()
			if driver.Collect(ctx, target).Failure != domain.PollTimeout {
				t.Fatal("cancel ignored")
			}
		})
	}
}

func TestCapacityUnits(t *testing.T) {
	for _, tc := range []struct{ sectors, size, want string }{{"0", "512", "0"}, {"2097152", "512", "1073741824"}, {"", "512", ""}, {"10", "0", ""}, {"18446744073709551615", "512", ""}, {"-1", "512", ""}} {
		got, err := bytesFromSectors(tc.sectors, tc.size)
		if got != tc.want || (err != nil) != (tc.want == "") {
			t.Fatal("invalid capacity conversion", tc.sectors, tc.size)
		}
	}
}

func TestAlarmCoverage(t *testing.T) {
	for _, tc := range []struct {
		name, body string
		ok         bool
	}{
		{"invalid error code", `{"error":{"code":1},"data":[]}`, false},
		{"empty but count nonzero", `{"error":{"code":0},"data":[]}`, false},
		{"no data", `{"error":{"code":0}}`, false},
		{"verified", `{"error":{"code":0},"data":[{"eventID":5,"sequence":2,"alarmObjId":"test","description":"SECRET"}]}`, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			files := fstest.MapFS{"alarm_currentalarm_count_200.json": {Data: []byte(`{"error":{"code":0},"data":{"COUNT":1}}`)}, "alarm_currentalarm_200.json": {Data: []byte(tc.body)}}
			c := &Capture{Counts: map[string]int{}}
			err := (ocean{archive: archive{ctx: t.Context(), root: files}}).alarms(c)
			if (err == nil) != tc.ok || !tc.ok && c.Observation.Alerts != nil {
				t.Fatal("unsafe list")
			}
			if tc.ok && strings.Contains((*c.Observation.Alerts)[0].Message, "SECRET") {
				t.Fatal("raw content exposed")
			}
		})
	}
}
func TestRejectTruncatedInventory(t *testing.T) {
	a := archive{ctx: t.Context(), root: fstest.MapFS{"schema": {Data: []byte(`{"fields":{"Fans":{"count":12}}}`)}}}
	if a.checkCounts("schema", map[string]int{"Fans": 11}) == nil || a.checkCounts("schema", map[string]int{"PowerSupplies": 0}) == nil {
		t.Fatal("truncated inventory accepted")
	}
}
