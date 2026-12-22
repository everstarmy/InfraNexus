package domain

import (
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestIncidentWatermarkAndDebounce(t *testing.T) {
	a := Incident{DeviceID: uuid.New()}
	start := time.Now()
	var watermark time.Time
	for _, step := range []struct {
		sec           int
		level, action string
	}{
		{1, "info", "clear"}, {0, "warning", "late"}, {2, "warning", "opened"}, {3, "info", "verifying"},
		{4, "critical", "escalated"}, {5, "info", "verifying"}, {5, "info", "late"}, {6, "info", "recovered"}, {7, "warning", "opened"},
	} {
		at := start.Add(time.Duration(step.sec) * time.Second)
		old := a.ID
		got := a.Advance(PassiveOutput{Key: "fault", Resource: "device", Required: 2, Recovery: step.level == "info", Level: step.level}, at, watermark)
		if got != step.action || got == "opened" && old == a.ID {
			t.Fatalf("second %d got %s, want %s", step.sec, got, step.action)
		}
		if at.After(watermark) {
			watermark = at
		}
	}
	if a.Occurrences != 1 || a.Pending != 0 || a.Level != "warning" || a.EndedAt != nil {
		t.Fatal(a)
	}
}
