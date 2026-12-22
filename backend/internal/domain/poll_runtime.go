package domain

import (
	"context"
	"time"

	"github.com/google/uuid"
)

type PollPolicy struct {
	ID              uuid.UUID  `json:"id"`
	Scope           string     `json:"scope"`
	Capability      Capability `json:"capability"`
	Enabled         bool       `json:"enabled"`
	IntervalSeconds int        `json:"interval_seconds"`
	TimeoutSeconds  int        `json:"timeout_seconds"`
	Version         int64      `json:"version"`
}

type PollRecord struct {
	DurationMS          *int64     `json:"-"`
	PeriodSeconds       int        `json:"-" gorm:"-"`
	Backfill            bool       `json:"-" gorm:"-"`
	ResultDigest        string     `json:"-"`
	SatelliteID         *uuid.UUID `json:"-"`
	SatelliteGeneration int64      `json:"-"`
	AddressID           *uuid.UUID `json:"address_id,omitempty"`
	ID                  uuid.UUID  `json:"id"`
	DeviceID            uuid.UUID  `json:"device_id"`
	EndpointID          uuid.UUID  `json:"endpoint_id"`
	Capability          Capability `json:"capability"`
	Version             int64      `json:"version"`
	Fingerprint         string     `json:"-"`
	ActorID             *uuid.UUID `json:"-"`
	RequestID           string     `json:"-"`
	State               string     `json:"state"`
	Reason              string     `json:"reason"`
	QueuedAt            time.Time  `json:"queued_at"`
	StartedAt           *time.Time `json:"started_at"`
	Deadline            time.Time  `json:"deadline"`
	FinishedAt          *time.Time `json:"finished_at"`
}

type PollTarget struct {
	TestOnly bool
	Device   CollectionDevice
	Serial   string
	Policy   PollPolicy
}

type PollResult struct {
	CompleteAlerts        bool            `json:"complete_alerts,omitempty"`
	Hardware              *[]ObservedPart `json:"hardware,omitempty"`
	CompleteConfiguration bool            `json:",omitempty"`
	AddressID             uuid.UUID
	Events                []FOSLogEntry
	ObservedAt            time.Time
	Failure               PollFailure
	RetryAfter            time.Duration
	Observation           *EquipmentObservation
}

type PollDriver interface {
	Supports(CollectionDevice, Capability) bool
	Collect(context.Context, PollTarget) PollResult
}

type PollRepository interface {
	RemoteIDs(context.Context, uuid.UUID) ([]uuid.UUID, error)
	RemoteTasks(context.Context, SatelliteIdentity, uuid.UUID) ([]PollRecord, error)
	Policies(context.Context) ([]PollPolicy, error)
	SetPolicy(context.Context, uuid.UUID, PollPolicy) error
	Candidates(context.Context) ([]uuid.UUID, error)
	Serial(context.Context, uuid.UUID) (string, error)
	Enqueue(context.Context, PollRecord) (PollRecord, error)
	Task(context.Context, uuid.UUID, uuid.UUID) (PollRecord, error)
	Expire(context.Context) error
	Pending(context.Context) ([]PollRecord, error)
	Start(context.Context, PollRecord) error
	End(context.Context, PollRecord, PollResult) error
}

type ProbeReport struct {
	Failure   PollFailure `json:"failure"`
	AddressID uuid.UUID   `json:"address_id"`
}
type PollService interface {
	RuntimeMetrics() *NodeRuntime
	RemotePollService
	TestConnection(context.Context, uuid.UUID, int64) (ProbeReport, error)
	Available(context.Context, []CollectionDevice) error
	Policies(context.Context) ([]PollPolicy, error)
	SetPolicy(context.Context, uuid.UUID, PollPolicy) error
	Immediate(context.Context, uuid.UUID, uuid.UUID, Capability, int64) (PollRecord, error)
	Task(context.Context, uuid.UUID, uuid.UUID) (PollRecord, error)
	Run(context.Context, PollDriver)
}
