package service

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/netip"
	"slices"
	"time"

	"github.com/google/uuid"
	apperr "infranexus/internal/core/errors"
	"infranexus/internal/core/requestmeta"
	"infranexus/internal/core/secret"
	"infranexus/internal/domain"
)

func withinNetworks(d domain.CollectionDevice) bool {
	var scope domain.SatelliteIdentity
	for _, raw := range d.SatelliteNetworks.Data() {
		prefix, err := netip.ParsePrefix(raw)
		if err != nil {
			return false
		}
		scope.Networks = append(scope.Networks, prefix)
	}
	return allowsAddresses(scope, d)
}

func authorized(i domain.SatelliteIdentity, d domain.CollectionDevice) bool {
	if i.NodeID != d.NodeID || i.Generation < 1 || i.Generation != d.SatelliteGeneration || !time.Now().Before(i.NotAfter) || len(d.AddressIDs) == 0 {
		return false
	}
	return allowsAddresses(i, d)
}
func allowsAddresses(i domain.SatelliteIdentity, d domain.CollectionDevice) bool {
	for _, id := range d.AddressIDs {
		ok := false
		for _, a := range d.Addresses {
			if a.ID == id {
				ip, err := netip.ParseAddr(a.Address)
				ok = err == nil && i.Allows(ip)
				break
			}
		}
		if !ok {
			return false
		}
	}
	return true
}

func (s *pollRuntime) Assignments(ctx context.Context, i domain.SatelliteIdentity) ([]domain.SatelliteAssignment, error) {
	ids, err := s.repo.RemoteIDs(ctx, i.NodeID)
	if err != nil {
		return nil, err
	}
	p, center, err := s.settings(ctx)
	if err != nil {
		return nil, err
	}
	queued, err := s.repo.RemoteTasks(ctx, i, uuid.Nil)
	if err != nil {
		return nil, err
	}
	commands := map[string]domain.PollRecord{}
	for _, q := range queued {
		commands[q.Fingerprint] = q
	}
	until := s.leaseLimit(i, time.Now())
	var out []domain.SatelliteAssignment
	for batch := range slices.Chunk(ids, 500) {
		rows, err := s.control.Devices(ctx, batch)
		if err != nil {
			return nil, err
		}
		for _, d := range rows {
			if !authorized(i, d) {
				continue
			}
			for _, c := range pollCapabilities {
				b, ok := s.resolve(d, c, p, center)
				if !ok {
					continue
				}
				q := commands[b.fingerprint]
				out = append(out, domain.SatelliteAssignment{DeviceID: d.DeviceID, EndpointID: d.EndpointID, Category: d.Category, Capability: c, CredentialID: d.CredentialID, CredentialVersion: d.CredentialVersion, Fingerprint: b.fingerprint, IntervalSeconds: b.target.Policy.IntervalSeconds, TimeoutSeconds: b.target.Policy.TimeoutSeconds, ValidUntil: until, CommandID: q.ID, QueuedAt: q.QueuedAt})
			}
		}
	}
	return out, nil
}

func (s *pollRuntime) remoteTask(ctx context.Context, i domain.SatelliteIdentity, id uuid.UUID) (domain.PollRecord, error) {
	var t domain.PollRecord
	if id == uuid.Nil {
		return t, apperr.ErrParamInvalid
	}
	rows, err := s.repo.RemoteTasks(ctx, i, id)
	if err != nil {
		return t, err
	}
	if len(rows) != 1 {
		return t, apperr.ErrPermissionDenied
	}
	return rows[0], nil
}
func remoteContext(ctx context.Context, t domain.PollRecord) context.Context {
	actor := ""
	if t.ActorID != nil {
		actor = t.ActorID.String()
		ctx = requestmeta.WithRequestID(ctx, t.RequestID)
	}
	return requestmeta.WithTask(ctx, t.ID.String(), actor)
}

func (s *pollRuntime) Begin(ctx context.Context, i domain.SatelliteIdentity, q domain.SatelliteCommand) (domain.SatelliteJob, error) {
	var empty domain.SatelliteJob
	b, err := s.lookup(ctx, q.DeviceID, q.Capability)
	if err != nil {
		return empty, err
	}
	d := b.target.Device
	if !authorized(i, d) || q.TaskID == uuid.Nil || q.Fingerprint != b.fingerprint {
		return empty, apperr.ErrPermissionDenied
	}
	now := time.Now().UTC()
	t := domain.PollRecord{SatelliteID: &i.NodeID, SatelliteGeneration: i.Generation, ID: q.TaskID, DeviceID: q.DeviceID, EndpointID: d.EndpointID, Version: d.Version, Capability: q.Capability, Fingerprint: b.fingerprint, QueuedAt: now, Deadline: i.NotAfter}
	if q.Manual {
		t, err = s.remoteTask(ctx, i, q.TaskID)
		if err != nil {
			return empty, err
		}
		if t.State != "queued" || t.Fingerprint != b.fingerprint || t.ActorID == nil {
			return empty, apperr.ErrPermissionDenied
		}
	}
	ctx = remoteContext(ctx, t)
	limit := now.Add(time.Duration(b.target.Policy.TimeoutSeconds) * time.Second)
	if limit.Before(t.Deadline) {
		t.Deadline = limit
	}
	if i.NotAfter.Before(t.Deadline) {
		t.Deadline = i.NotAfter
	}
	if !now.Before(t.Deadline) {
		return empty, apperr.ErrResourceConflict
	}
	job, err := s.job(ctx, i, b, t.Deadline)
	if err != nil {
		return empty, err
	}
	t.StartedAt = &now
	if err = s.repo.Start(ctx, t); err != nil {
		return empty, err
	}
	return job, nil
}

func (s *pollRuntime) Upload(ctx context.Context, i domain.SatelliteIdentity, u domain.SatelliteUpload) error {
	if u.TaskID == uuid.Nil || u.DurationMS != nil && (*u.DurationMS < 0 || *u.DurationMS > 86400000) {
		return apperr.ErrParamInvalid
	}
	rows, err := s.repo.RemoteTasks(ctx, i, u.TaskID)
	if err != nil {
		return err
	}
	var t domain.PollRecord
	if len(rows) == 1 {
		t = rows[0]
	} else if u.Lease != "" {
		t, err = s.backfill(i, u)
		if err != nil {
			return err
		}
	} else {
		return apperr.ErrPermissionDenied
	}
	ctx = remoteContext(ctx, t)
	raw, err := json.Marshal(u)
	if err != nil {
		return err
	}
	hash := sha256.Sum256(raw)
	digest := hex.EncodeToString(hash[:])
	if t.ResultDigest == digest {
		return nil
	}
	if t.State != "running" || t.StartedAt == nil || !time.Now().Before(t.Deadline) || (!t.Backfill && u.Lease != "") {
		return apperr.ErrResourceConflict
	}
	b, err := s.lookup(ctx, t.DeviceID, t.Capability)
	if err != nil {
		return err
	}
	d := b.target.Device
	if !authorized(i, d) || b.fingerprint != t.Fingerprint {
		return apperr.ErrPermissionDenied
	}
	r := u.Result
	if t.Backfill && r.Failure == domain.PollOK && (r.ObservedAt.Before(*t.StartedAt) || r.ObservedAt.After(t.StartedAt.Add(time.Duration(b.target.Policy.TimeoutSeconds)*time.Second))) {
		return apperr.ErrParamInvalid
	}
	if r.AddressID != uuid.Nil {
		if !slices.Contains(d.AddressIDs, r.AddressID) {
			return apperr.ErrPermissionDenied
		}
		t.AddressID = &r.AddressID
	}
	t.State = "succeeded"
	switch r.Failure {
	case domain.PollOK:
		if t.AddressID == nil || r.ObservedAt.Before(t.StartedAt.Add(-30*time.Second)) || r.ObservedAt.After(time.Now().Add(30*time.Second)) || r.ObservedAt.After(t.Deadline) {
			return apperr.ErrParamInvalid
		}
		history := t.Capability == domain.Alerts && d.Adapter == "brocade.fos"
		needsObservation := !history && t.Capability != domain.Probe
		if d.Adapter != "brocade.fos" && r.Observation != nil {
			o := r.Observation
			if t.Capability == domain.Performance && !domain.ValidGaugeSample(*o) {
				return apperr.ErrParamInvalid
			}
			if o.Source != d.Adapter || r.CompleteConfiguration != (t.Capability == domain.Configuration) || (o.LogicalConfig != nil) != r.CompleteConfiguration || (o.Metrics != nil) != (t.Capability == domain.Performance) || (r.Hardware != nil) != (t.Capability == domain.Health) || (o.Alerts != nil) != (t.Capability == domain.Alerts) || r.CompleteAlerts != (t.Capability == domain.Alerts) {
				return apperr.ErrParamInvalid
			}
		}
		if r.CompleteAlerts && (t.Capability != domain.Health && t.Capability != domain.Alerts || r.Observation == nil || r.Observation.Alerts == nil) {
			return apperr.ErrParamInvalid
		}
		if needsObservation != (r.Observation != nil) || history != (r.Events != nil) {
			return apperr.ErrParamInvalid
		}
		if r.Hardware != nil && (t.Capability != domain.Health || (d.Adapter == "brocade.fos" && !domain.ValidHardware(*r.Hardware) || d.Adapter != "brocade.fos" && !domain.ValidExpansionHardware(d.Adapter, *r.Hardware))) {
			return apperr.ErrParamInvalid
		}
		if r.Observation != nil && (!r.ObservedAt.Equal(r.Observation.ObservedAt) || validateObservation(*r.Observation, d.Category) != nil) {
			return apperr.ErrParamInvalid
		}
		for _, e := range r.Events {
			if e.Time.IsZero() || e.Code == "" || len(e.Code) > 128 || len(e.Message) > 4096 || len(e.Severity) > 32 {
				return apperr.ErrParamInvalid
			}
		}
	case domain.PollIdentity, domain.PollNetwork, domain.PollAuth, domain.PollTLS, domain.PollForbidden, domain.PollUnsupported, domain.PollLimited, domain.PollTransient, domain.PollParse, domain.PollTimeout:
		t.State, t.Reason = "failed", string(r.Failure)
		r = domain.PollResult{}
	default:
		return apperr.ErrParamInvalid
	}
	t.PeriodSeconds = b.target.Policy.IntervalSeconds
	t.DurationMS = u.DurationMS
	t.ResultDigest = digest
	return s.repo.End(ctx, t, r)
}

func (s *pollRuntime) job(ctx context.Context, i domain.SatelliteIdentity, b binding, deadline time.Time) (domain.SatelliteJob, error) {
	var err error
	var empty domain.SatelliteJob
	d := b.target.Device
	job := domain.SatelliteJob{Target: b.target, Deadline: deadline, SessionKey: uuid.NewString()}
	job.Target.Device.Addresses = nil
	job.Target.Device.Credential = ""
	for _, p := range i.Networks {
		job.Networks = append(job.Networks, p.String())
	}
	job.Target.Serial, err = s.repo.Serial(ctx, d.DeviceID)
	if err != nil {
		return empty, err
	}
	job.Paths, err = s.paths.Paths(ctx, d)
	if err != nil {
		return empty, err
	}
	if job.Target.Serial == "" || len(job.Paths) != len(d.AddressIDs) {
		return empty, apperr.ErrPermissionDenied
	}
	cipher, err := secret.New(job.SessionKey)
	if err != nil {
		return empty, err
	}
	for j, p := range job.Paths {
		ip, err := netip.ParseAddr(p.Address)
		if err != nil || !i.Allows(ip) || d.AddressIDs[j] != p.ID || p.Kind != "password" {
			return empty, apperr.ErrPermissionDenied
		}
		raw, err := s.cipher.Decrypt(p.EncryptedPayload)
		if err != nil {
			return empty, err
		}
		sealed, err := cipher.Encrypt(raw)
		if err != nil {
			return empty, err
		}
		job.Sealed = append(job.Sealed, sealed)
		job.Paths[j].EncryptedPayload = ""
	}

	return job, nil
}
