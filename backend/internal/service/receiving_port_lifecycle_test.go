package service

import (
	"testing"

	"github.com/google/uuid"

	"infranexus/internal/domain"
)

func TestOpticTarget(t *testing.T) {
	fixed := domain.DevicePort{ID: uuid.New(), PortName: "QSFP0", Protocol: "FC", Terminations: []domain.PortTermination{{Number: "48"}, {Number: "49"}}}
	card := domain.DevicePort{ID: uuid.New(), PortName: "FC0", SlotKey: new("SLOT-03"), Protocol: "FC", Terminations: []domain.PortTermination{{Number: "0"}}}
	ports := []domain.DevicePort{fixed, card}
	for slot, want := range map[string]uuid.UUID{"QSFP0": fixed.ID, "FC-49#0": fixed.ID, "3/0": card.ID, "BLADE 3/FC0": card.ID, "3/FC-0": card.ID, "0": uuid.Nil, "Unknown": uuid.Nil, "": uuid.Nil, "4/0": uuid.Nil} {
		if got := opticTarget(slot, ports); got != want {
			t.Errorf("slot %s got %s want %s", slot, got, want)
		}
	}
	if opticTarget("3/0", append(ports, card)) != uuid.Nil {
		t.Fatal("ambiguous socket linked")
	}
}
