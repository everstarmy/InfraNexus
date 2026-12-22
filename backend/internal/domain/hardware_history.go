package domain

import (
	"context"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/datatypes"
)

type ObservedPart struct {
	Kind     string `json:"kind"`
	Slot     string `json:"slot"`
	Serial   string `json:"serial"`
	Model    string `json:"model"`
	Revision string `json:"revision"`
}
type HardwareEvidence struct {
	ID         uuid.UUID                          `json:"id"`
	DeviceID   uuid.UUID                          `json:"device_id"`
	TaskID     uuid.UUID                          `json:"task_id"`
	Version    int64                              `json:"version"`
	Source     string                             `json:"source"`
	ObservedAt time.Time                          `json:"observed_at"`
	LastSeenAt time.Time                          `json:"last_seen_at"`
	Parts      datatypes.JSONType[[]ObservedPart] `gorm:"type:jsonb" json:"parts"`
	ReviewedAt *time.Time                         `json:"reviewed_at"`
	Reviewer   *uuid.UUID                         `json:"reviewer"`
	Note       string                             `json:"note"`
	ActionID   *uuid.UUID                         `json:"action_id"`
}
type HardwareReview struct {
	EvidenceID uuid.UUID  `json:"evidence_id"`
	ActionID   *uuid.UUID `json:"action_id"`
	Note       string     `json:"note"`
}
type LedgerPart struct {
	Spec          datatypes.JSONType[AssetSpec] `gorm:"type:jsonb" json:"spec"`
	StartOrder    string                        `json:"start_order"`
	EndOrder      string                        `json:"end_order"`
	ID            uuid.UUID                     `json:"id"`
	Kind          string                        `json:"kind"`
	Model         string                        `json:"model"`
	RevisionID    uuid.UUID                     `json:"revision_id"`
	Serial        string                        `json:"serial"`
	Slot          string                        `json:"slot"`
	Quantity      int                           `json:"quantity"`
	Required      bool                          `json:"required"`
	Placement     string                        `json:"placement"`
	RecordedAt    time.Time                     `json:"recorded_at"`
	EndedAt       *time.Time                    `json:"ended_at"`
	StartActionID *uuid.UUID                    `json:"start_action_id"`
	EndActionID   *uuid.UUID                    `json:"end_action_id"`
}
type HardwareHistory struct {
	Purchase     string             `json:"purchase"`
	DeviceModel  string             `json:"device_model"`
	AcceptedAt   *time.Time         `json:"accepted_at"`
	Purchased    []LedgerPart       `json:"purchased"`
	Accepted     []LedgerPart       `json:"accepted"`
	Allocations  []LedgerPart       `json:"allocations"`
	Observations []HardwareEvidence `json:"observations"`
}
type HardwareHistoryRepository interface {
	History(context.Context, uuid.UUID, time.Time, int64) (HardwareHistory, error)
	Review(context.Context, uuid.UUID, uuid.UUID, HardwareReview) error
}
type HardwareHistoryService interface{ HardwareHistoryRepository }

// Both FOS inventories must be present. Empty or ambiguous groups cannot
// establish the absence of the previously visible units.
func ValidHardware(parts []ObservedPart) bool {
	if len(parts) > 512 {
		return false
	}
	seen := map[string]bool{}
	fan, power := false, false
	for _, p := range parts {
		switch p.Kind {
		case "fan":
			fan = true
		case "power-supply":
			power = true
		default:
			return false
		}
		key := p.Kind + "/" + p.Slot
		n, err := strconv.Atoi(p.Slot)
		if err != nil || n < 1 || strconv.Itoa(n) != p.Slot || seen[key] || len(p.Serial) > 128 || len(p.Model) > 128 || len(p.Revision) > 128 || strings.ContainsRune(p.Serial+p.Model+p.Revision, 0) {
			return false
		}
		seen[key] = true
	}
	return fan && power
}

// ValidExpansionHardware keeps the FOS fan/power contract isolated. The
// decoder checks collection coverage before supplying a complete inventory.
func ValidExpansionHardware(adapter string, parts []ObservedPart) bool {
	var required []string
	switch adapter {
	case "huawei.oceanstor":
		required = []string{"controller", "disk"}
	case "h3c.redfish":
		required = []string{"cpu", "memory", "disk", "fan", "power-supply", "raid", "nic"}
	default:
		return false
	}
	if len(parts) > 4096 {
		return false
	}
	seen := map[string]bool{}
	kinds := map[string]bool{}
	for _, p := range parts {
		key := p.Kind + "/" + p.Slot
		if !slices.Contains(required, p.Kind) || seen[key] || strings.TrimSpace(p.Slot) == "" || len(p.Slot) > 128 || len(p.Model) > 128 || len(p.Revision) > 128 || len(p.Serial) > 128 || strings.ContainsAny(p.Slot+p.Model+p.Serial+p.Revision, "\x00\r\n") {
			return false
		}
		if (p.Kind == "controller" || p.Kind == "disk" || p.Kind == "memory") && strings.TrimSpace(p.Serial) == "" {
			return false
		}
		seen[key] = true
		kinds[p.Kind] = true
	}
	for _, kind := range required {
		if !kinds[kind] {
			return false
		}
	}
	return true
}
