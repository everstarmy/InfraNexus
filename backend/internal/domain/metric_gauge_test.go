package domain

import (
	"math"
	"testing"
	"time"
)

func TestGaugeSampleContract(t *testing.T) {
	now := time.Now()
	earlier := now.Add(-time.Second)
	temp := ObservedMetricReading{Key: "temperature", Subject: "1", Value: -5}
	fan := ObservedMetricReading{Key: "fan_speed", Subject: "1", Value: 0}
	valid := func(items ...ObservedMetricReading) bool {
		return ValidGaugeSample(EquipmentObservation{ObservedAt: now, Source: "h3c.redfish", Metrics: &items})
	}
	if !valid(temp, fan) || valid(temp, temp) || valid() {
		t.Fatal("invalid series identity handling")
	}
	for _, bad := range []ObservedMetricReading{
		{Key: "temperature", Subject: "1", Value: math.Inf(1)},
		{Key: "fan_speed", Subject: "1", Value: -1},
		{Key: "system_power", Subject: "1", Value: 1},
		{Key: "temperature", Subject: " ", Value: 0},
		{Key: "pool_free_bytes", Subject: "1", Value: 0},
		{Key: "temperature", Subject: "1", ObservedAt: &earlier},
	} {
		if valid(bad) {
			t.Fatal("invalid reading accepted", bad.Key)
		}
	}
}
