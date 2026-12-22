package satellite

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"github.com/google/uuid"
	apperr "infranexus/internal/core/errors"
	"infranexus/internal/domain"
	"regexp"
	"slices"
	"sync"
	"time"
)

const maxBinary = 96 << 20

var versionRE = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$`)
var digestRE = regexp.MustCompile(`^[0-9a-f]{64}$`)
var platformRE = regexp.MustCompile(`^(linux|darwin)/(amd64|arm64)$`)
var actions = []string{"stop", "start", "pause", "resume", "resync", "diagnose", "test", "restart", "upgrade", "rollback", "debug", "info", "warn", "error"}

func Manifest(v domain.SatelliteRelease) []byte {
	return []byte(fmt.Sprintf("InfraNexus/satellite/v1\nstate=2\n%s\n%s\n%s\n", v.Platform, v.Version, v.Digest))
}
func verifyManifest(key ed25519.PublicKey, v domain.SatelliteRelease) bool {
	return len(key) == 32 && versionRE.MatchString(v.Version) && platformRE.MatchString(v.Platform) && digestRE.MatchString(v.Digest) && ed25519.Verify(key, Manifest(v), v.Signature)
}
func verifyArtifact(key ed25519.PublicKey, v domain.SatelliteRelease, data []byte) bool {
	return len(data) > 0 && len(data) <= maxBinary && verifyManifest(key, v) && fmt.Sprintf("%x", sha256.Sum256(data)) == v.Digest
}

type operations struct {
	repo     domain.OpsRepository
	key      ed25519.PublicKey
	mu       sync.Mutex
	actor    uuid.UUID
	digest   string
	deadline time.Time
	data     []byte
}

func NewOperations(repo domain.OpsRepository, pub string) (domain.OpsService, error) {
	key, err := hex.DecodeString(pub)
	if err != nil || pub != "" && len(key) != 32 {
		return nil, invalid
	}
	return &operations{repo: repo, key: key}, nil
}
func (s *operations) List(ctx context.Context, n int) (domain.OpsPage, error) {
	if n < 0 || n > 1000000 {
		return domain.OpsPage{}, apperr.ErrParamInvalid
	}
	return s.repo.List(ctx, n)
}
func (s *operations) Act(ctx context.Context, actor uuid.UUID, in domain.OpsInput) error {
	if actor == uuid.Nil {
		return apperr.ErrPermissionDenied
	}
	switch in.Action {
	case "upload":
		v := in.Release
		if !verifyManifest(s.key, v) || len(in.Data) == 0 || len(in.Data) > 4<<20 {
			return apperr.ErrParamInvalid
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		if in.Offset == 0 {
			if len(s.data) > 0 && s.actor != actor && time.Now().Before(s.deadline) {
				return apperr.ErrResourceConflict
			}
			s.actor = actor
			s.digest = v.Digest
			s.deadline = time.Now().Add(10 * time.Minute)
			s.data = nil
		}
		if s.actor != actor || in.Offset != len(s.data) || s.digest != v.Digest || time.Now().After(s.deadline) || len(s.data)+len(in.Data) > maxBinary {
			return apperr.ErrResourceConflict
		}
		s.data = append(s.data, in.Data...)
		if !in.Final {
			return nil
		}
		data := s.data
		s.data = nil
		if !verifyArtifact(s.key, v, data) {
			return apperr.ErrParamInvalid
		}
		v.Actor = actor
		return s.repo.Publish(ctx, v, data)
	case "promote", "cancel":
		if in.Batch == uuid.Nil {
			return apperr.ErrParamInvalid
		}
	default:
		if !slices.Contains(actions, in.Action) || len(in.Targets) < 1 || len(in.Targets) > 500 || in.Canary < 0 || in.Canary > len(in.Targets) || in.Action == "upgrade" && (in.Release.ID == uuid.Nil || len(s.key) == 0) {
			return apperr.ErrParamInvalid
		}
		for _, t := range in.Targets {
			if t.NodeID == uuid.Nil || t.Generation < 1 {
				return apperr.ErrParamInvalid
			}
		}
	}
	return s.repo.Schedule(ctx, actor, in)
}
func (s *operations) Exchange(ctx context.Context, i domain.SatelliteIdentity, q domain.OpsRequest) (domain.OpsReply, error) {
	if i.NodeID == uuid.Nil || i.Generation <= 0 || !time.Now().Before(i.NotAfter) || q.Offset < 0 || q.Offset >= maxBinary || q.ID == uuid.Nil && q.Offset != 0 {
		return domain.OpsReply{}, apperr.ErrPermissionDenied
	}
	if q.Result != "" {
		r := q.Report
		if q.ID == uuid.Nil || !slices.Contains([]string{"succeeded", "failed", "rolled_back"}, q.Result) || !versionRE.MatchString(r.Version) || !platformRE.MatchString(r.Platform) || !slices.Contains([]string{"running", "paused", "stopped"}, r.Mode) || !slices.Contains([]string{"debug", "info", "warn", "error"}, r.Level) || len(r.Events) > 32 || r.Assignments < 0 {
			return domain.OpsReply{}, apperr.ErrParamInvalid
		}
		for _, e := range r.Events {
			if !safeEvent(e) {
				return domain.OpsReply{}, apperr.ErrParamInvalid
			}
		}
	}
	out, err := s.repo.Exchange(ctx, i, q)
	if err == nil && out.Job.ReleaseID != nil && !verifyManifest(s.key, out.Release) {
		return domain.OpsReply{}, apperr.ErrPermissionDenied
	}
	return out, err
}
