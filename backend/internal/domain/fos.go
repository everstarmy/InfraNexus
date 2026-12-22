package domain

import (
	"context"
	"encoding/json"
	"time"

	"github.com/google/uuid"
)

// FOSReader returns the requested object within the FOS Response envelope.
// A zero FID means an unqualified request, never vf-id=0.
type FOSReader interface {
	ReadFOS(context.Context, string, int) (json.RawMessage, error)
}

// FOSLogEntry is a historical event. It is not evidence of a currently active fault.
type FOSLogEntry struct {
	Time     time.Time `json:"time-stamp"`
	Code     string    `json:"message-id"`
	Sequence int64     `json:"sequence-number"`
	Severity string    `json:"severity-level"`
	FID      int       `json:"fabric-id"`
	Message  string    `json:"message-text"`
}

type FOSSnapshot struct {
	Hardware    *[]ObservedPart
	Observation EquipmentObservation
	Events      []FOSLogEntry
	// Statistics are not necessarily available for every virtual fabric.
	StatisticsPorts int
}

type FOSPath struct {
	ID                uuid.UUID
	Address           string
	Port              int
	CredentialID      uuid.UUID
	CredentialVersion int64
	Kind              string
	EncryptedPayload  string `json:"-"`
	Current           bool
}

type FOSPathRepository interface {
	Paths(context.Context, CollectionDevice) ([]FOSPath, error)
}
