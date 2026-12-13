package service

import (
	"gorm.io/datatypes"
	"infranexus/internal/domain"
	"math"
	"testing"
	"time"
)

func TestEquipmentProjection(t *testing.T) {
	group := func(kind string, n int, spec domain.AssetSpec) domain.HardwareGroup {
		return domain.HardwareGroup{Kind: kind, Quantity: n, Spec: datatypes.NewJSONType(spec)}
	}
	cores, ports, cache, capacity, speed := 16, 2, int64(0), int64(1024), int64(32000)
	ddr := "DDR5"
	groups := []domain.HardwareGroup{
		group("cpu", 2, domain.AssetSpec{Cores: &cores}), group("nic", 2, domain.AssetSpec{PortCount: &ports}), group("memory", 8, domain.AssetSpec{MemoryGeneration: &ddr}),
		group("controller", 1, domain.AssetSpec{CacheBytes: &cache}), group("disk", 4, domain.AssetSpec{CapacityBytes: &capacity}), group("disk", 2, domain.AssetSpec{}),
		group("optical_module", 6, domain.AssetSpec{SpeedMbps: &speed})}
	for _, tc := range []struct {
		category, field, label string
		value, qty             int64
	}{
		{"server", "cpu_cores", "DDR5", 32, 8}, {"fc_switch", "optical_modules", "32 Gbps", 6, 6}, {"storage", "controller_cache_bytes", "规格未登记", 0, 6},
	} {
		t.Run(tc.category, func(t *testing.T) {
			projection := equipmentConfiguration(domain.DeviceLedgerInfo{Category: tc.category, Hardware: groups})
			found := false
			for _, fact := range projection.Facts {
				if fact.Key == tc.field {
					found = true
					if fact.Value == nil || *fact.Value != tc.value {
						t.Errorf("incorrect total: %+v", fact)
					}
				}
				if (fact.Key == "cpu_threads" || fact.Key == "disk_raw_bytes") && fact.Value != nil {
					t.Error("missing specs reported as complete")
				}
			}
			if !found || len(projection.Breakdown) != 1 || projection.Breakdown[0].Label != tc.label || int64(projection.Breakdown[0].Quantity) != tc.qty {
				t.Fatalf("incorrect breakdown: %+v", projection)
			}
			plan := monitoringPlan(tc.category)
			if plan.Status != "not_connected" || plan.PlannedSource == "" || len(plan.Metrics) != 3 {
				t.Fatal("missing monitoring plan")
			}
			for _, m := range plan.Metrics {
				if m.Readings == nil || len(m.Readings) != 0 || m.Scope == "" {
					t.Fatalf("incorrect initial metric: %+v", m)
				}
			}
		})
	}
	huge := int64(math.MaxInt64)
	inv := equipmentConfiguration(domain.DeviceLedgerInfo{Category: "storage", Hardware: []domain.HardwareGroup{group("disk", 2, domain.AssetSpec{CapacityBytes: &huge})}})
	if inv.Facts[0].Value != nil {
		t.Error("overflowed total")
	}
	if equipmentConfiguration(domain.DeviceLedgerInfo{Category: "other"}) != nil || monitoringPlan("other") != nil {
		t.Error("unsupported category given a profile")
	}
}

func TestLogicalObservationMatchesDevice(t *testing.T) {
	for _, tc := range []struct {
		category, kind string
		valid          bool
	}{
		{"storage", "mapping", true}, {"fc_switch", "zone", true}, {"storage", "zone", false}, {"fc_switch", "volume", false}, {"server", "pool", false},
	} {
		t.Run(tc.category+"_"+tc.kind, func(t *testing.T) {
			obs := domain.EquipmentObservation{Source: "collector", ObservedAt: time.Now().Add(-time.Minute), Health: "healthy", LogicalConfig: &[]domain.LogicalObject{{Kind: tc.kind, Name: "app01"}}}
			if err := validateObservation(obs, tc.category); (err == nil) != tc.valid {
				t.Fatalf("unexpected validation result: %v", err)
			}
		})
	}
}

func TestAlertFingerprintEnrichmentAndTelemetry(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Second)
	a1 := domain.EquipmentAlert{Code: "PSU_FAIL", Level: "critical", Subject: "PSU 1", Message: "电源模块掉电"}
	a2 := domain.EquipmentAlert{Level: "warning", Subject: "风扇 2", Message: "转速偏低"}
	fp1 := alertFingerprint(a1)
	fp2 := alertFingerprint(a2)
	if fp1 == "" || fp2 == "" || fp1 == fp2 {
		t.Fatalf("unexpected fingerprints: %q %q", fp1, fp2)
	}
	// Code-based fingerprint remains stable even if message wording changes.
	a1ChangedMsg := domain.EquipmentAlert{Code: "PSU_FAIL", Level: "critical", Subject: "PSU 1", Message: "电压异常"}
	if alertFingerprint(a1ChangedMsg) != fp1 {
		t.Fatal("expected code-based fingerprint to stay stable across message changes")
	}

	metrics := []domain.ObservedMetricReading{
		{Key: "inlet_temperature", Subject: "Front Ambient", Value: 24.5},
		{Key: "system_power", Subject: "Chassis", Value: 410},
	}
	alerts := []domain.EquipmentAlert{a1, a2}
	obs := &domain.EquipmentObservation{
		ObservedAt: now,
		Source:     "Redfish",
		Health:     "critical",
		Alerts:     &alerts,
		Metrics:    &metrics,
	}
	handlings := []domain.EquipmentAlertHandling{
		{Fingerprint: fp1, Status: "acknowledged", Note: "已通知现场值班"},
		{Fingerprint: "historical-fp", Status: "resolved", Note: "旧磁盘已更换"},
	}

	enriched, history := enrichObservation(obs, handlings)
	if enriched == nil || enriched.Alerts == nil || len(*enriched.Alerts) != 2 {
		t.Fatalf("expected 2 enriched alerts, got %+v", enriched)
	}
	if (*enriched.Alerts)[0].Fingerprint != fp1 || (*enriched.Alerts)[0].Handling == nil || (*enriched.Alerts)[0].Handling.Status != "acknowledged" {
		t.Fatalf("first alert missing attached handling: %+v", (*enriched.Alerts)[0])
	}
	if (*enriched.Alerts)[1].Fingerprint != fp2 || (*enriched.Alerts)[1].Handling != nil {
		t.Fatalf("second alert should have fingerprint without handling: %+v", (*enriched.Alerts)[1])
	}
	if len(history) != 1 || history[0].Fingerprint != "historical-fp" {
		t.Fatalf("expected 1 historical handling, got %+v", history)
	}

	summary := buildObservationSummary(obs, handlings)
	if summary == nil || summary.ActiveAlertCount != 2 || summary.UnhandledAlertCount != 2 || summary.CriticalAlertCount != 1 {
		t.Fatalf("unexpected observation summary: %+v", summary)
	}
	resolved := []domain.EquipmentAlertHandling{{Fingerprint: fp1, Status: "resolved"}, {Fingerprint: fp2, Status: "suppressed"}}
	summaryDone := buildObservationSummary(obs, resolved)
	if summaryDone.UnhandledAlertCount != 0 {
		t.Fatalf("expected 0 unhandled alerts when resolved/suppressed, got %d", summaryDone.UnhandledAlertCount)
	}

	mon := monitoringWithObservation("server", enriched)
	if mon.Status != "connected" {
		t.Fatalf("expected connected monitoring status, got %q", mon.Status)
	}
	if len(mon.Metrics[0].Readings) != 1 || mon.Metrics[0].Readings[0].Value != 24.5 {
		t.Fatalf("expected inlet_temperature reading, got %+v", mon.Metrics[0].Readings)
	}
	if monNil := monitoringWithObservation("server", &domain.EquipmentObservation{ObservedAt: now, Source: "Redfish", Health: "healthy"}); monNil.Status != "not_connected" {
		t.Fatalf("expected not_connected when metrics are absent, got %q", monNil.Status)
	}

	invalidMetrics := []domain.ObservedMetricReading{{Key: "", Value: 10}}
	if err := validateObservation(domain.EquipmentObservation{
		ObservedAt: now.Add(-time.Minute),
		Source:     "Redfish",
		Health:     "healthy",
		Metrics:    &invalidMetrics,
	}, "server"); err == nil {
		t.Fatal("expected validation failure for empty metric key")
	}
}

func TestSANScopes(t *testing.T) {
	active := domain.LogicalObject{Kind: "active_config", Name: "Prod", Context: "A", FID: new(1), Members: []string{"db"}}
	zone := domain.LogicalObject{Kind: "effective_zone", Name: "db", Context: "A", FID: new(1), Members: []string{"10:00:00:00:00:01:02:03", "2,12"}}
	other := active
	other.FID = new(2)
	otherZone := zone
	otherZone.FID = new(2)
	if err := validateSAN([]domain.LogicalObject{active, zone, other, otherZone}, true); err != nil {
		t.Fatal(err)
	}
	duplicate := active
	duplicate.Name = "Another"
	for _, rows := range [][]domain.LogicalObject{
		{active, zone, duplicate}, {zone},
		{{Kind: "mapping", Name: "LUN", Context: "A", Members: []string{"1000000000000001", "5000000000000001"}}},
		{{Kind: "defined_config", Name: "cfg", Context: "A", Members: []string{"missing"}}},
		{{Kind: "zone", Name: "z", Context: "A", Members: []string{"missing"}}},
		{active},
		{{Kind: "unsupported", Name: "A", Context: "A"}},
		{{Kind: "alias", Name: "A", Context: "A", Members: []string{"invalid"}}},
		{{Kind: "port", Name: "0", Context: "A", FID: new(129)}},
		{{Kind: "endpoint", Name: "1000000000000001", Context: "A", Attributes: map[string]string{"role": "target", "port": "3/1"}}},
	} {
		if validateSAN(rows, true) == nil {
			t.Errorf("accepted invalid SAN records: %+v", rows)
		}
	}
}
