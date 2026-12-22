package brocade

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"

	"infranexus/internal/domain"
)

// Replay is scoped to one explicit asset and one immutable external capture.
// No request can supply a filesystem path or select another device's capture.
type replay struct {
	device uuid.UUID
	reader domain.FOSReader
	at     time.Time
}

func NewReplayDriver(id uuid.UUID, reader domain.FOSReader, at time.Time) domain.PollDriver {
	return &replay{id, reader, at}
}

func (r *replay) Supports(d domain.CollectionDevice, c domain.Capability) bool {
	return r.device != uuid.Nil && d.DeviceID == r.device && d.Adapter == "brocade.fos" && d.Category == "fc_switch" && d.ValidationLevel == "replay" && r.reader != nil && !r.at.IsZero() && supported(c)
}

func (r *replay) Collect(ctx context.Context, t domain.PollTarget) domain.PollResult {
	if !r.Supports(t.Device, t.Policy.Capability) {
		return domain.PollResult{Failure: domain.PollUnsupported}
	}
	if t.Serial == "" {
		return domain.PollResult{Failure: domain.PollIdentity}
	}
	return readCapability(ctx, r.reader, t, r.at, true)
}

func supported(c domain.Capability) bool {
	switch c {
	case domain.Configuration, domain.Probe, domain.Health, domain.Performance, domain.Alerts:
		return true
	}
	return false
}

func readCapability(ctx context.Context, reader domain.FOSReader, t domain.PollTarget, at time.Time, offline bool) domain.PollResult {
	snap, err := collect(ctx, reader, at, t.Serial, t.Policy.Capability)
	if errors.Is(err, errIdentity) {
		return domain.PollResult{Failure: domain.PollIdentity}
	}
	if err != nil {
		return domain.PollResult{Failure: domain.PollParse}
	}
	result := domain.PollResult{ObservedAt: at}
	switch t.Policy.Capability {
	case domain.Probe:
	case domain.Alerts:
		if snap.Events == nil {
			return domain.PollResult{Failure: domain.PollParse}
		}
		result.Events = snap.Events
	default:
		if offline {
			snap.Observation.Source = "Brocade FOS REST (offline replay)"
		}
		result.Observation = &snap.Observation
		result.Hardware = snap.Hardware
		result.CompleteConfiguration = t.Policy.Capability == domain.Configuration && snap.Observation.LogicalConfig != nil
	}
	return result
}
