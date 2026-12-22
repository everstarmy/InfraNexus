package service

import (
	"context"
	"encoding/json"
	"time"

	"github.com/google/uuid"
	apperr "infranexus/internal/core/errors"
	"infranexus/internal/domain"
)

// Only the center can mint or inspect this authenticated envelope. No
// credentials appear in the evidence carried back with historical samples.
type leaseProof struct {
	Purpose                string
	Node, Device, Endpoint uuid.UUID
	Generation, Version    int64
	Capability             domain.Capability
	Fingerprint            string
	From, Until            time.Time
}

func (s *pollRuntime) leaseLimit(i domain.SatelliteIdentity, now time.Time) time.Time {
	hours := i.LeaseHours
	if hours == 0 {
		hours = s.leaseHours
	}
	until := now.Add(time.Duration(hours) * time.Hour)
	if i.NotAfter.Before(until) {
		return i.NotAfter
	}
	return until
}
func (s *pollRuntime) Lease(ctx context.Context, i domain.SatelliteIdentity, q domain.SatelliteCommand) (domain.SatelliteLease, error) {
	var zero domain.SatelliteLease
	b, err := s.lookup(ctx, q.DeviceID, q.Capability)
	if err != nil {
		return zero, err
	}
	d := b.target.Device
	if q.Manual || q.TaskID != uuid.Nil || !authorized(i, d) || q.Fingerprint != b.fingerprint {
		return zero, apperr.ErrPermissionDenied
	}
	now := time.Now().UTC()
	until := s.leaseLimit(i, now)
	job, err := s.job(ctx, i, b, until)
	if err != nil {
		return zero, err
	}
	proof := leaseProof{"satellite-poll-v1", i.NodeID, d.DeviceID, d.EndpointID, i.Generation, d.Version, q.Capability, b.fingerprint, now, until}
	raw, err := json.Marshal(proof)
	if err != nil {
		return zero, err
	}
	token, err := s.cipher.Encrypt(string(raw))
	if err != nil {
		return zero, err
	}
	// Repeat eligibility after resolving paths and credentials.
	current, err := s.lookup(ctx, q.DeviceID, q.Capability)
	if err != nil {
		return zero, err
	}
	if !authorized(i, current.target.Device) || current.fingerprint != b.fingerprint {
		return zero, apperr.ErrPermissionDenied
	}
	return domain.SatelliteLease{Token: token, IssuedAt: now, ValidUntil: until, Job: job}, nil
}
func (s *pollRuntime) backfill(i domain.SatelliteIdentity, u domain.SatelliteUpload) (domain.PollRecord, error) {
	var p leaseProof
	var zero domain.PollRecord
	if len(u.Lease) > 4096 || u.StartedAt == nil {
		return zero, apperr.ErrParamInvalid
	}
	raw, err := s.cipher.Decrypt(u.Lease)
	now := time.Now()
	if err != nil || json.Unmarshal([]byte(raw), &p) != nil || p.Purpose != "satellite-poll-v1" || p.Node != i.NodeID || p.Generation != i.Generation || u.StartedAt.Before(p.From) || !u.StartedAt.Before(p.Until) || u.StartedAt.After(now.Add(30*time.Second)) || u.StartedAt.Before(now.Add(-30*24*time.Hour)) || !u.Result.ObservedAt.Before(p.Until) {
		return zero, apperr.ErrPermissionDenied
	}
	return domain.PollRecord{Backfill: true, ID: u.TaskID, SatelliteID: &i.NodeID, SatelliteGeneration: i.Generation, DeviceID: p.Device, EndpointID: p.Endpoint, Capability: p.Capability, Fingerprint: p.Fingerprint, Version: p.Version, QueuedAt: *u.StartedAt, StartedAt: u.StartedAt, State: "running", Deadline: u.StartedAt.Add(30 * 24 * time.Hour)}, nil
}
