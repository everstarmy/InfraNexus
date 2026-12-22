package passive

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"log/slog"
	"net/netip"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/datatypes"
	apperr "infranexus/internal/core/errors"
	"infranexus/internal/core/secret"
	"infranexus/internal/domain"
)

type service struct {
	tls     TLSFiles
	repo    domain.PassiveRepository
	cipher  *secret.Cipher
	log     *slog.Logger
	enabled bool
	hours   int
}

func New(repo domain.PassiveRepository, c *secret.Cipher, log *slog.Logger, enabled bool, hours int, files ...TLSFiles) domain.PassiveService {
	if hours <= 0 {
		hours = 72
	}
	var local TLSFiles
	if len(files) > 0 {
		local = files[0]
	}
	return &service{local, repo, c, log.With("component", "collection.passive"), enabled, hours}
}
func protocol(v string) bool { return v == "snmp" || v == "syslog" }
func (s *service) Catalog(ctx context.Context, proto string, node uuid.UUID, version int64) (domain.PassiveCatalog, error) {
	out := domain.PassiveCatalog{Enabled: s.enabled}
	if !protocol(proto) || version < -1 {
		return out, apperr.ErrParamInvalid
	}
	if proto == "snmp" {
		out.Builtins = builtin
	}
	var err error
	if out.Center, err = s.repo.Center(ctx); err != nil {
		return out, err
	}
	out.Revisions, err = s.repo.Revisions(ctx, proto, node, version)
	return out, err
}
func inside(networks []string, addr netip.Addr) bool {
	for _, v := range networks {
		n, err := netip.ParsePrefix(v)
		if err == nil && n.Contains(addr) {
			return true
		}
	}
	return false
}
func (s *service) credential(ctx context.Context, g *domain.PassiveGrant) error {
	cfg := g.Revision.Policy.Data()
	if cfg.Protocol != "snmp" {
		return nil
	}
	encrypted, version, err := s.repo.Credential(ctx, cfg.Credential)
	if err != nil {
		return err
	}
	raw, err := s.cipher.Decrypt(encrypted)
	var v struct {
		ID                    uuid.UUID
		Version               int64
		Kind, Username, Value string
	}
	if err != nil || raw == "" || json.Unmarshal([]byte(raw), &v) != nil || v.ID != cfg.Credential || v.Version != version || v.Value == "" || v.Kind != "snmp_community" && v.Kind != "snmp_usm" {
		return apperr.ErrParamInvalid.WithMessage("SNMP 凭据无效或已撤销")
	}
	g.Kind, g.Username, g.Value, g.CredentialVersion = v.Kind, v.Username, v.Value, version
	return nil
}
func (s *service) Publish(ctx context.Context, actor uuid.UUID, e domain.PassiveEdit) error {
	p := e.Policy
	if !s.enabled {
		return apperr.ErrResourceConflict.WithMessage("请先启用 TimescaleDB")
	}
	if p.Port == 0 {
		p.Port = 162
		if p.Protocol == "syslog" {
			p.Port = 514
		}
	}
	if p.Protocol == "syslog" {
		if p.TLSPort == 0 {
			p.TLSPort = 6514
		}
		if len(p.Transports) == 0 {
			p.Transports = []string{"udp"}
		}
		if p.TLSPort < 1 || p.TLSPort > 65535 || len(p.Transports) > 3 || len(p.Modules) > 0 || p.Credential != uuid.Nil {
			return apperr.ErrParamInvalid
		}
		for j, v := range p.Transports {
			if !slices.Contains([]string{"udp", "tcp", "tls"}, v) || slices.Contains(p.Transports[:j], v) {
				return apperr.ErrParamInvalid
			}
		}
		if slices.Contains(p.Transports, "tcp") && slices.Contains(p.Transports, "tls") && p.Port == p.TLSPort {
			return apperr.ErrParamInvalid
		}
	} else if len(p.Transports) != 0 {
		return apperr.ErrParamInvalid
	}
	if actor == uuid.Nil || e.Version < 0 || !protocol(p.Protocol) || p.Node == uuid.Nil || !symbol.MatchString(p.Space) || p.Port < 1 || p.Port > 65535 || len(p.Networks) > 64 || len(p.Sources) > 2048 || p.Enabled && len(p.Networks) == 0 {
		return apperr.ErrParamInvalid
	}
	for _, v := range p.Networks {
		n, err := netip.ParsePrefix(v)
		if err != nil || n != n.Masked() || n.Bits() == 0 {
			return apperr.ErrParamInvalid
		}
	}
	for _, b := range p.Sources {
		ip, err := netip.ParseAddr(b.IP)
		if err != nil || ip.Zone() != "" || ip.String() != b.IP || !inside(p.Networks, ip) || b.Device == uuid.Nil || b.From != nil && b.Until != nil && !b.From.Before(*b.Until) {
			return apperr.ErrParamInvalid
		}
		if b.Engine != "" {
			if v, err := hex.DecodeString(b.Engine); err != nil || len(v) < 5 || len(v) > 32 || strings.ToLower(b.Engine) != b.Engine {
				return apperr.ErrParamInvalid
			}
		}
	}
	if raw, err := json.Marshal(p); err != nil || len(raw) > 1<<20 {
		return apperr.ErrParamInvalid
	}
	if _, err := compile(p); err != nil {
		return err
	}
	rev := domain.PassiveRevision{ID: uuid.New(), Version: e.Version + 1, Protocol: p.Protocol, Node: p.Node, Actor: actor, CreatedAt: time.Now().UTC(), Policy: datatypes.NewJSONType(p)}
	if p.Enabled {
		if err := s.credential(ctx, &domain.PassiveGrant{Revision: rev}); err != nil {
			return err
		}
	}
	return s.repo.Publish(ctx, rev)
}
func (s *service) Records(ctx context.Context, q domain.PassiveQuery) ([]domain.PassiveRecord, error) {
	if len(q.Search) > 128 || !protocol(q.Protocol) || len(q.Source) > 64 || len(q.Status) > 32 || len(q.OID) > 512 {
		return nil, apperr.ErrParamInvalid
	}
	if !s.enabled {
		return []domain.PassiveRecord{}, nil
	}
	return s.repo.List(ctx, q)
}
func (s *service) Trial(ctx context.Context, e domain.PassiveEdit) (domain.PassiveAnalysis, error) {
	var zero domain.PassiveAnalysis
	if e.SampleID == uuid.Nil {
		return zero, apperr.ErrParamInvalid
	}
	prog, err := compile(e.Policy)
	if err != nil {
		return zero, err
	}
	rows, err := s.Records(ctx, domain.PassiveQuery{Protocol: e.Policy.Protocol, ID: e.SampleID, Node: e.Policy.Node})
	if err != nil {
		return zero, err
	}
	if len(rows) != 1 {
		return zero, apperr.ErrParamInvalid
	}
	return prog.analyze(rows[0].Sample.Data(), rows[0].Device, rows[0].Status), nil
}

type permit struct {
	Scope, Kind            string
	Node, Revision         uuid.UUID
	Generation, Credential int64
	Issued, Until          time.Time
	Protocol               string
}

func (s *service) Grants(ctx context.Context, i domain.SatelliteIdentity) ([]domain.PassiveGrant, error) {
	var out []domain.PassiveGrant
	if !s.enabled {
		return out, nil
	}
	now := time.Now().UTC()
	hours := i.LeaseHours
	if hours <= 0 {
		hours = s.hours
	}
	end := now.Add(time.Duration(hours) * time.Hour)
	if i.Generation > 0 && i.NotAfter.Before(end) {
		end = i.NotAfter
	}
	if i.Generation == 0 {
		end = now.Add(15 * time.Second)
	}
	if i.NodeID == uuid.Nil || !end.After(now) {
		return nil, apperr.ErrPermissionDenied
	}
	for _, proto := range []string{"snmp", "syslog"} {
		rows, err := s.repo.Revisions(ctx, proto, i.NodeID, 0)
		if err != nil {
			return nil, err
		}
		if len(rows) == 0 {
			continue
		}
		v := rows[0]
		p := v.Policy.Data()
		if !p.Enabled {
			continue
		}
		if i.Generation > 0 {
			allowed := true
			for _, raw := range p.Networks {
				n, err := netip.ParsePrefix(raw)
				if err != nil || !slices.ContainsFunc(i.Networks, func(scope netip.Prefix) bool { return scope.Bits() <= n.Bits() && scope.Contains(n.Addr()) }) {
					allowed = false
				}
			}
			if !allowed {
				continue
			}
		}
		g := domain.PassiveGrant{Revision: v, Issued: now, Until: end, Generation: i.Generation}
		if err = s.credential(ctx, &g); err != nil {
			if _, ok := err.(*apperr.DomainError); ok {
				continue
			}
			return nil, err
		}
		raw, err := json.Marshal(permit{"passive-v1", g.Kind, i.NodeID, v.ID, i.Generation, g.CredentialVersion, now, end, proto})
		if err != nil {
			return nil, err
		}
		if g.Token, err = s.cipher.Encrypt(string(raw)); err != nil {
			return nil, err
		}
		out = append(out, g)
	}
	return out, nil
}
func resolve(p domain.PassivePolicy, m domain.PassivePacket) (*uuid.UUID, string) {
	var id *uuid.UUID
	for _, b := range p.Sources {
		if b.IP != m.Source || b.Engine != "" && b.Engine != m.Sample.Engine || b.From != nil && m.Received.Before(*b.From) || b.Until != nil && !m.Received.Before(*b.Until) {
			continue
		}
		if id != nil && *id != b.Device {
			return nil, "ambiguous"
		}
		id = &b.Device
	}
	if id == nil {
		return nil, "unknown"
	}
	return id, ""
}
func (s *service) UploadPassive(ctx context.Context, i domain.SatelliteIdentity, u domain.SatelliteUpload) error {
	denied := apperr.ErrPermissionDenied
	if !s.enabled || u.Passive == nil || u.TaskID == uuid.Nil || u.Lease == "" || len(u.Lease) > 2048 {
		return denied
	}
	m := *u.Passive
	raw, err := s.cipher.Decrypt(u.Lease)
	var token permit
	if err != nil || json.Unmarshal([]byte(raw), &token) != nil || token.Scope != "passive-v1" || token.Node != i.NodeID || token.Generation != i.Generation || m.Received.Before(token.Issued) || !m.Received.Before(token.Until) || m.Received.After(time.Now().Add(30*time.Second)) || m.Received.Before(time.Now().AddDate(0, 0, -90)) {
		return denied
	}
	addr, err := netip.ParseAddr(m.Source)
	if err != nil || addr.String() != m.Source || i.Generation > 0 && (!i.Allows(addr) || !time.Now().Before(i.NotAfter)) {
		return denied
	}
	rows, err := s.repo.Revisions(ctx, token.Protocol, i.NodeID, 0)
	if err != nil {
		return err
	}
	if len(rows) != 1 || rows[0].ID != token.Revision {
		return denied
	}
	cfg := rows[0].Policy.Data()
	if !cfg.Enabled || !inside(cfg.Networks, addr) {
		return denied
	}
	prog, err := compile(cfg)
	if err != nil {
		return err
	}
	sample := m.Sample
	if token.Protocol == "snmp" && (token.Kind == "snmp_usm") != (sample.Version == "v3") {
		return denied
	}
	if token.Protocol == "syslog" && (len(sample.Variables) == 0 || sample.Variables[0].OID != "transport" || !slices.Contains(cfg.Transports, sample.Variables[0].Value)) {
		return denied
	}
	if !validSample(token.Protocol, &sample, prog) {
		return apperr.ErrParamInvalid
	}
	device, status := resolve(cfg, m)
	a := prog.analyze(sample, device, status)
	row := domain.PassiveRecord{ID: u.TaskID, Received: m.Received, Node: i.NodeID, Source: m.Source, Device: device, Revision: token.Revision, Space: cfg.Space, Protocol: cfg.Protocol, Status: a.Status, Sample: datatypes.NewJSONType(sample), Analysis: datatypes.NewJSONType(a)}
	data, err := json.Marshal(sample)
	if err != nil {
		return err
	}
	fingerprint := sha256.Sum256(data)
	key := i.NodeID.String() + "/" + m.Source + "/" + u.TaskID.String() + "/" + hex.EncodeToString(fingerprint[:])
	if sample.Kind == "inform" {
		key = i.NodeID.String() + "/" + cfg.Space + "/" + m.Source + "/" + hex.EncodeToString(fingerprint[:])
	}
	return s.repo.Store(ctx, row, key, i.Generation, token.Credential)
}
func validSample(proto string, s *domain.PassiveSample, g *program) bool {
	if len(s.Variables) > 128 || len(s.Engine) > 64 || len(s.Enterprise) > 512 {
		return false
	}
	if proto == "snmp" {
		if !oid(s.OID) || !slices.Contains([]string{"v1", "v2c", "v3"}, s.Version) || s.Kind != "trap" && s.Kind != "inform" || s.Version == "v1" && s.Kind == "inform" {
			return false
		}
		if s.Enterprise != "" && !oid(s.Enterprise) {
			return false
		}
		if s.Engine != "" {
			if _, err := hex.DecodeString(s.Engine); err != nil {
				return false
			}
		}
	} else if s.Version != "syslog" || s.Kind != "log" || len(s.OID) > 64 {
		return false
	}
	for j, v := range s.Variables {
		if proto == "snmp" && !oid(v.OID) || proto == "syslog" && !symbol.MatchString(v.OID) || len(v.Type) > 40 || len(v.Value) > 4096 || len(v.Hex) > 2048 || strings.ContainsRune(v.Value, 0) {
			return false
		}
		v.Display = ""
		v.Label = ""
		if v.Hex != "" {
			if _, err := hex.DecodeString(v.Hex); err != nil {
				return false
			}
		}
		if sensitive.MatchString(v.Value) || proto == "snmp" && (v.Hex != "" || v.Type == "OctetString") && !g.entry(v.OID).Public {
			v.Hex = ""
			v.Value = "[已脱敏]"
		}
		s.Variables[j] = v
	}
	return true
}
