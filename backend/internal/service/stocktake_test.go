package service

import (
	"testing"
	"time"

	"github.com/google/uuid"

	"infranexus/internal/domain"
)

func TestCountReconciliationRequiresScanAfterLatestArrival(t *testing.T) {
	at := time.Now().UTC()
	spare := domain.CountDisk{ID: uuid.New(), Serial: "SPARE", Kind: "stored"}
	held := domain.CountDisk{ID: uuid.New(), Code: "PART-HELD", Kind: "quarantined"}
	opening := []domain.CountDisk{spare, held}
	moves := []domain.CountMovement{{PartID: spare.ID, RecordedAt: at}, {PartID: spare.ID, Incoming: true, RecordedAt: at.Add(time.Hour)}}
	scan := domain.CountScan{PartID: &spare.ID, Status: "present", Label: spare.Serial}
	scan.UpdatedAt = at.Add(-time.Minute)
	diff := countDifferences(opening, opening, []domain.CountScan{scan}, moves)
	if len(diff) != 2 || diff[0].Reason != "期间入库后待核实" || diff[1].Label != held.Code || diff[1].Reason != "账内未扫" {
		t.Fatalf("unexpected discrepancies: %+v", diff)
	}
	scan.UpdatedAt = at.Add(2 * time.Hour)
	diff = countDifferences(opening, opening, []domain.CountScan{scan}, moves)
	if len(diff) != 1 || diff[0].Label != held.Code {
		t.Fatalf("unexpected discrepancies after rescan: %+v", diff)
	}
}
