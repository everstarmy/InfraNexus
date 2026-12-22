package service

import (
	"testing"

	"infranexus/internal/domain"
)

func TestPortTemplates(t *testing.T) {
	port := func(name, number string, idx *int) domain.PortTemplate {
		return domain.PortTemplate{Name: name, Protocol: "FC", Connector: "SFP", SpeedMbps: 32000, Channels: []domain.PortChannel{{Number: number, Index: idx}}}
	}
	a, b := port("P0", "0", new(0)), port("P1", "1", nil)
	for _, tc := range []struct {
		name, kind string
		count      *int
		ports      []domain.PortTemplate
		valid      bool
	}{
		{"dual HBA", "hba", new(2), []domain.PortTemplate{a, b}, true},
		{"X7 blade relative numbering", "other", nil, []domain.PortTemplate{a}, true},
		{"controller", "controller", nil, []domain.PortTemplate{b}, true},
		{"incomplete HBA", "hba", new(2), []domain.PortTemplate{a}, false},
		{"optical module", "optical_module", nil, []domain.PortTemplate{a}, false},
		{"duplicate name", "nic", nil, []domain.PortTemplate{a, port("p0", "2", nil)}, false},
		{"duplicate number", "nic", nil, []domain.PortTemplate{a, port("P1", "0", nil)}, false},
		{"duplicate index zero", "nic", nil, []domain.PortTemplate{a, port("P1", "1", new(0))}, false},
		{"negative index", "nic", nil, []domain.PortTemplate{port("P0", "0", new(-1))}, false},
		{"empty channels", "nic", nil, []domain.PortTemplate{{Name: "P0", Protocol: "FC", Connector: "SFP", SpeedMbps: 32000}}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			err := validatePortTemplates(tc.ports, tc.kind, true, domain.AssetSpec{PortCount: tc.count})
			if (err == nil) != tc.valid {
				t.Fatalf("valid=%v, got %v", tc.valid, err)
			}
		})
	}
}
