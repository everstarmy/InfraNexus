package brocade

import (
	"testing"
	"time"

	"infranexus/internal/domain"
)

// Synthetic two-switch fabric. The E-port is ISL evidence only, not an
// assertion of the far-end physical channel or an effective storage path.
func TestPanelFabric(t *testing.T) {
	s := sample{
		"chassis/chassis": `{"vf-enabled":false,"product-name":"6510","serial-number":"fixture"}`,
		"fru/blade":       `[{"slot-number":0,"blade-type":"sw blade","fc-port-count":2,"blade-state":"enabled"}]`,
		"fibrechannel-switch/fibrechannel-switch": `[{"name":"lab-a","domain-id":1,"vf-id":-1,"firmware-version":"v8.2.3e2"}]`,
		"fabric/fabric-switch":                    `[{"name":"lab-a","domain-id":1},{"name":"lab-b","domain-id":2}]`,
		"interface/fibrechannel":                  `[{"name":"0/0","default-index":0,"wwn":"20:00:00:00:00:00:00:01","operational-status":2,"speed":16000000000,"pod-license-status":true},{"name":"0/1","wwn":"20:00:00:00:00:00:00:02","port-type":7,"trunk-port-enabled":1,"operational-status":2,"pod-license-status":false}]`,
		"name-server/fibrechannel-name-server":    `[{"port-name":"10:00:00:00:00:00:00:01","fabric-port-name":"20:00:00:00:00:00:00:01","port-index":0,"fc4-features":"initiator"}]`,
		"zone/defined-configuration":              `{"alias":[{"alias-name":"lab-host","member-entry":{"alias-entry-name":["10:00:00:00:00:00:00:01"]}}],"zone":[{"zone-name":"lab-zone","member-entry":{"entry-name":["lab-host","50:00:00:00:00:00:00:01"]}}],"cfg":[{"cfg-name":"lab-cfg","member-zone":{"zone-name":["lab-zone"]}}]}`,
		"zone/effective-configuration":            `{"cfg-name":"lab-cfg","enabled-zone":[{"zone-name":"lab-zone","member-entry":{"entry-name":["10:00:00:00:00:00:00:01","50:00:00:00:00:00:00:01"]}}]}`,
	}
	run := func() (domain.FOSSnapshot, error) {
		return collect(t.Context(), s, time.Now(), "fixture", domain.Configuration)
	}
	snap, err := run()
	if err != nil {
		t.Fatal(err)
	}
	counts := map[string]int{}
	for _, o := range *snap.Observation.LogicalConfig {
		counts[o.Kind]++
		a := o.Attributes
		if o.Name == "0/0" && (a["default-index"] != "0" || a["index"] != "" || a["speed"] != "16") {
			t.Fatal("index or rate")
		}
		if o.Name == "0/1" && (a["speed"] != "" || a["pod-license-status"] != "false" || a["trunk-port-enabled"] != "1") {
			t.Fatal("absent speed or POD")
		}
		if o.Kind == "endpoint" && (a["port-index"] != "0" || a["port"] != "" || a["fabric-port-name"] != "20:00:00:00:00:00:00:01") {
			t.Fatal("login evidence")
		}
	}
	for kind, n := range map[string]int{"port": 2, "fabric": 2, "endpoint": 1, "alias": 1, "zone": 1, "active_config": 1, "defined_config": 1, "effective_zone": 1} {
		if counts[kind] != n {
			t.Fatal(kind)
		}
	}
	for key, body := range map[string]string{
		"fru/blade":              `[]`,
		"interface/fibrechannel": `[{"name":"0/0","wwn":"20:00:00:00:00:00:00:01","operational-status":2},{"name":"0/1","wwn":"20:00:00:00:00:00:00:01","operational-status":2}]`,
	} {
		old := s[key]
		s[key] = body
		if out, err := run(); err == nil || out.Observation.LogicalConfig != nil {
			t.Fatal("accepted inconsistent inventory")
		}
		s[key] = old
	}
}
