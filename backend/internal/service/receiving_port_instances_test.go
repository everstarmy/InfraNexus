package service

import (
	"testing"

	"infranexus/internal/domain"
)

func TestPortBladeGuard(t *testing.T) {
	for _, tc := range []struct{ panel, slot, blade, issue string }{
		{"X7-4", "SLOT-3", "FC64-48", ""},
		{"X7-8", "BLADE 12", "FC32-X7-48", ""},
		{"X7-4", "SLOT-3", "unidentified", "unknown_blade"},
		{"X7-4", "SLOT-3", "FC64-48 FC64-64", "unknown_blade"},
		{"X7-4 / X7-8", "SLOT-3", "FC64-48", "unknown_blade"},
		{"X7-4", "SLOT-3", "CR64-4", "blade_slot_conflict"},
		{"X7-8", "SLOT-7", "FC64-48", "blade_slot_conflict"},
		{"X7-4", "SLOT-9", "FC64-48", "invalid_slot"},
		{"X7-4", "CP0", "CPX7", ""},
		{"X7-4", "SLOT-6", "CR64-4", ""},
	} {
		if got := bladeIssue(domain.PortHost{Kind: "fc_switch", Panel: tc.panel}, domain.PortHost{Name: tc.blade, SlotKey: tc.slot}); got != tc.issue {
			t.Errorf("%+v got %s", tc, got)
		}
	}
}
