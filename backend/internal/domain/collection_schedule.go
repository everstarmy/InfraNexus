package domain

import (
	"time"

	"github.com/google/uuid"
)

type Capability string

const (
	Probe         Capability = "probe"
	Configuration Capability = "configuration"
	Health        Capability = "health"
	Performance   Capability = "performance"
	Alerts        Capability = "alerts"
)

type PollKey struct {
	Endpoint   uuid.UUID
	Capability Capability
}

// Version is the monotonic assignment generation, including eligibility changes.
type PollAssignment struct {
	PollKey
	Version           int64
	Category          string
	CredentialID      uuid.UUID
	CredentialVersion int64
	Interval, Timeout time.Duration
	ValidUntil        time.Time
	Enabled           bool
}

type PollTask struct {
	PollAssignment
	ID                     uuid.UUID
	Manual                 bool
	Due, Started, Deadline time.Time
}

type PollFailure string

const (
	PollIdentity    PollFailure = "identity"
	PollOK          PollFailure = ""
	PollNetwork     PollFailure = "network"
	PollAuth        PollFailure = "authentication"
	PollTLS         PollFailure = "certificate"
	PollForbidden   PollFailure = "permission"
	PollUnsupported PollFailure = "unsupported"
	PollLimited     PollFailure = "rate_limit"
	PollTransient   PollFailure = "transient"
	PollParse       PollFailure = "parse"
	PollTimeout     PollFailure = "timeout"
)

type PollDispatch struct {
	Lag             time.Duration
	Skipped, Merged int64
	Start           []PollTask
	Expired         []uuid.UUID
}

type PollStatus struct {
	Next               time.Time
	Blocked            PollFailure
	Skipped, Coalesced int64
}

type CollectionScheduler interface {
	Assign(PollAssignment) error
	Immediate(PollKey, int64) (uuid.UUID, error)
	Restore(PollKey, int64, uuid.UUID, time.Time) error
	Dispatch() PollDispatch
	Finish(PollTask, PollFailure, time.Duration) error
	Status(PollKey) (PollStatus, bool)
}
