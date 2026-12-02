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
		{"server", "cpu_cores", "DDR5", 32, 8}, {"fc_switch", "optical_modules", "32000 Mbps", 6, 6}, {"storage", "controller_cache_bytes", "规格未登记", 0, 6},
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
