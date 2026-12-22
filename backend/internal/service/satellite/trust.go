// Package satellite defines the local trust boundary for enrollment and
// per-RPC identity verification. It never transports a node private key.
package satellite

import (
	"bytes"
	"context"
	"crypto"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"math/big"
	"net/netip"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"

	apperr "infranexus/internal/core/errors"
	"infranexus/internal/domain"
)

type trust struct {
	repo domain.SatelliteRepository
	ca   *x509.Certificate
	key  crypto.Signer
	now  func() time.Time
	pin  [32]byte
}

func New(repo domain.SatelliteRepository, ca *x509.Certificate, key crypto.Signer, now func() time.Time) (domain.SatelliteTrust, error) {
	if repo == nil || ca == nil || key == nil || now == nil || !ca.IsCA || !ca.BasicConstraintsValid || ca.KeyUsage&x509.KeyUsageCertSign == 0 || len(ca.Raw) == 0 {
		return nil, errors.New("invalid satellite CA")
	}
	pub, err := x509.MarshalPKIXPublicKey(key.Public())
	if err != nil || !bytes.Equal(ca.RawSubjectPublicKeyInfo, pub) {
		return nil, errors.New("satellite CA key mismatch")
	}
	return &trust{repo, ca, key, now, sha256.Sum256(ca.Raw)}, nil
}

func digest(req domain.SatelliteRequest) string {
	h := sha256.New()
	h.Write([]byte("InfraNexus satellite request v1"))
	h.Write(req.NodeID[:])
	h.Write(req.Nonce[:])
	h.Write(req.CA[:])
	h.Write(binary.BigEndian.AppendUint64(nil, uint64(req.IssuedAt)))
	h.Write(req.CSR)
	return hex.EncodeToString(h.Sum(nil))
}

// MakeRequest runs on the node after verification of the pinned center.
// The returned short code is displayed locally, never sent as an approval.
func MakeRequest(id uuid.UUID, key ed25519.PrivateKey, ca [32]byte, at time.Time) (domain.SatelliteRequest, string, error) {
	var r domain.SatelliteRequest
	if id == uuid.Nil || len(key) != ed25519.PrivateKeySize {
		return r, "", apperr.ErrParamInvalid
	}
	csr, err := x509.CreateCertificateRequest(rand.Reader, &x509.CertificateRequest{Subject: pkix.Name{CommonName: id.String()}}, key)
	if err != nil {
		return r, "", err
	}
	r = domain.SatelliteRequest{NodeID: id, Nonce: uuid.New(), IssuedAt: at.Unix(), CA: ca, CSR: csr}
	hash := digest(r)
	r.Proof = ed25519.Sign(key, []byte(hash))
	return r, hash[:12], nil
}

func validateCSR(raw []byte, id uuid.UUID) (ed25519.PublicKey, error) {
	if len(raw) > 4096 {
		return nil, apperr.ErrPermissionDenied
	}
	csr, err := x509.ParseCertificateRequest(raw)
	if err != nil || csr.Subject.CommonName != id.String() || csr.CheckSignature() != nil {
		return nil, apperr.ErrPermissionDenied
	}
	key, ok := csr.PublicKey.(ed25519.PublicKey)
	if !ok {
		return nil, apperr.ErrPermissionDenied
	}
	return key, nil
}

func (s *trust) Submit(ctx context.Context, r domain.SatelliteRequest) (uuid.UUID, error) {
	now := s.now().UTC()
	if r.NodeID == uuid.Nil || r.Nonce == uuid.Nil || r.CA != s.pin || r.IssuedAt < now.Unix()-300 || r.IssuedAt > now.Unix()+30 || now.Before(s.ca.NotBefore) || !now.Before(s.ca.NotAfter) {
		return uuid.Nil, apperr.ErrPermissionDenied
	}
	key, err := validateCSR(r.CSR, r.NodeID)
	if err != nil {
		return uuid.Nil, err
	}
	hash := digest(r)
	if !ed25519.Verify(key, []byte(hash), r.Proof) {
		return uuid.Nil, apperr.ErrPermissionDenied
	}
	fingerprint := sha256.Sum256(key)
	row, err := s.repo.Submit(ctx, domain.Enrollment{ID: uuid.New(), NodeID: r.NodeID, RequestDigest: hash, CSR: r.CSR, KeyFingerprint: hex.EncodeToString(fingerprint[:]), CAFingerprint: hex.EncodeToString(s.pin[:]), RequestedAt: now, ExpiresAt: now.Add(15 * time.Minute)})
	return row.ID, err
}

func networks(values []string) ([]netip.Prefix, error) {
	if len(values) == 0 {
		return nil, apperr.ErrParamInvalid
	}
	var allowed []netip.Prefix
	for _, v := range values {
		p, err := netip.ParsePrefix(v)
		if err != nil || p.Bits() == 0 || p.Masked() != p || p.Addr().Is4In6() {
			return nil, apperr.ErrParamInvalid
		}
		allowed = append(allowed, p)
	}
	return allowed, nil
}

func (s *trust) Approve(ctx context.Context, a domain.SatelliteApproval) ([]byte, error) {
	a.Name = strings.TrimSpace(a.Name)
	a.Group = strings.TrimSpace(a.Group)
	if a.LeaseHours < 0 || a.LeaseHours > 720 || a.ActorID == uuid.Nil || a.RequestID == uuid.Nil || a.Name == "" || len(a.Name) > 128 || a.Group == "" || len(a.Group) > 128 {
		return nil, apperr.ErrParamInvalid
	}
	if _, err := networks(a.Networks); err != nil {
		return nil, err
	}
	row, err := s.repo.Request(ctx, a.RequestID)
	if err != nil {
		return nil, err
	}
	now := s.now().UTC()
	if row.State != "pending" || !now.Before(row.ExpiresAt) || row.CAFingerprint != hex.EncodeToString(s.pin[:]) || len(row.RequestDigest) != 64 || subtle.ConstantTimeCompare([]byte(a.PairingCode), []byte(row.RequestDigest[:12])) != 1 {
		return nil, apperr.ErrPermissionDenied
	}
	row.Certificate, err = s.issue(row, now)
	if err != nil {
		return nil, err
	}
	if err := s.repo.Approve(ctx, row, a, now); err != nil {
		return nil, err
	}
	return row.Certificate, nil
}

func (s *trust) Revoke(ctx context.Context, actor, id uuid.UUID, generation int64) error {
	if actor == uuid.Nil || id == uuid.Nil || generation < 1 {
		return apperr.ErrParamInvalid
	}
	return s.repo.Revoke(ctx, actor, id, generation, s.now().UTC())
}

// Authenticate requires a completed, verified TLS client handshake. Repeat
// for each operation so revocation also invalidates open connections.
func (s *trust) Authenticate(ctx context.Context, state tls.ConnectionState) (domain.SatelliteIdentity, error) {
	var zero domain.SatelliteIdentity
	if !state.HandshakeComplete || len(state.VerifiedChains) == 0 || len(state.PeerCertificates) == 0 {
		return zero, apperr.ErrPermissionDenied
	}
	leaf := state.PeerCertificates[0]
	roots := x509.NewCertPool()
	roots.AddCert(s.ca)
	now := s.now()
	if _, err := leaf.Verify(x509.VerifyOptions{Roots: roots, CurrentTime: now, KeyUsages: []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth}}); err != nil || !now.Before(leaf.NotAfter) || leaf.IsCA {
		return zero, apperr.ErrPermissionDenied
	}
	id, err := uuid.Parse(leaf.Subject.CommonName)
	if err != nil {
		return zero, apperr.ErrPermissionDenied
	}
	row, err := s.repo.Active(ctx, id)
	if err != nil {
		return zero, err
	}
	if !bytes.Equal(row.Certificate, leaf.Raw) || leaf.Subject.SerialNumber != strconv.FormatInt(row.Generation, 10) {
		return zero, apperr.ErrPermissionDenied
	}
	scope, err := networks(row.Networks.Data())
	if err != nil {
		return zero, err
	}
	return domain.SatelliteIdentity{LeaseHours: row.LeaseHours, NodeID: id, NotAfter: leaf.NotAfter, Generation: row.Generation, Networks: scope}, nil
}

func (s *trust) issue(row domain.Enrollment, now time.Time) ([]byte, error) {
	key, err := validateCSR(row.CSR, row.NodeID)
	if err != nil {
		return nil, err
	}
	fingerprint := sha256.Sum256(key)
	if row.KeyFingerprint != hex.EncodeToString(fingerprint[:]) || now.Before(s.ca.NotBefore) || !now.Before(s.ca.NotAfter) {
		return nil, apperr.ErrPermissionDenied
	}
	expiry := now.Add(30 * 24 * time.Hour)
	if expiry.After(s.ca.NotAfter) {
		expiry = s.ca.NotAfter
	}
	serial := uuid.New()
	cert := &x509.Certificate{SerialNumber: new(big.Int).SetBytes(serial[:]), Subject: pkix.Name{CommonName: row.NodeID.String(), SerialNumber: strconv.FormatInt(row.Generation, 10)}, NotBefore: now.Truncate(time.Second), NotAfter: expiry, KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth}, BasicConstraintsValid: true}
	return x509.CreateCertificate(rand.Reader, cert, s.ca, key, s.key)
}

func (s *trust) Nodes(ctx context.Context) ([]domain.SatelliteNode, error) {
	rows, err := s.repo.Nodes(ctx)
	now := s.now()
	for i, r := range rows {
		if r.State == "pending" && !now.Before(r.ExpiresAt) {
			rows[i].State = "expired"
		}
		if r.State == "approved" {
			cert, err := x509.ParseCertificate(r.Certificate)
			if err != nil {
				return nil, err
			}
			rows[i].Certificate = nil
			rows[i].ExpiresAt = cert.NotAfter
			rows[i].Online = now.Before(cert.NotAfter) && r.LastHeartbeatAt != nil && !now.Before(*r.LastHeartbeatAt) && now.Sub(*r.LastHeartbeatAt) <= 30*time.Second
		}
	}
	return rows, err
}

func (s *trust) Reject(ctx context.Context, actor, id uuid.UUID) error {
	if actor == uuid.Nil || id == uuid.Nil {
		return apperr.ErrParamInvalid
	}
	return s.repo.Reject(ctx, actor, id, s.now().UTC())
}

func proof(id uuid.UUID, at int64) []byte {
	return binary.BigEndian.AppendUint64(append([]byte("InfraNexus claim v1"), id[:]...), uint64(at))
}

func MakeClaim(id uuid.UUID, at time.Time, key ed25519.PrivateKey) domain.CertificateClaim {
	return domain.CertificateClaim{RequestID: id, Time: at.Unix(), Signature: ed25519.Sign(key, proof(id, at.Unix()))}
}

func (s *trust) Claim(ctx context.Context, q domain.CertificateClaim) (domain.CertificateReply, error) {
	var out domain.CertificateReply
	now := s.now()
	if q.Time < now.Unix()-60 || q.Time > now.Unix()+30 {
		return out, apperr.ErrPermissionDenied
	}
	e, err := s.repo.Request(ctx, q.RequestID)
	if err != nil {
		return out, err
	}
	key, err := validateCSR(e.CSR, e.NodeID)
	if err != nil || !ed25519.Verify(key, proof(q.RequestID, q.Time), q.Signature) || e.CAFingerprint != hex.EncodeToString(s.pin[:]) {
		return out, apperr.ErrPermissionDenied
	}
	out.State = e.State
	if e.State == "pending" && !now.Before(e.ExpiresAt) {
		out.State = "expired"
	}
	if e.State == "approved" {
		out.Certificate = e.Certificate
	}
	return out, nil
}

func (s *trust) Renew(ctx context.Context, id domain.SatelliteIdentity, csr []byte) ([]byte, error) {
	e, err := s.repo.Active(ctx, id.NodeID)
	if err != nil {
		return nil, err
	}
	now := s.now().UTC()
	old, err := x509.ParseCertificate(e.Certificate)
	if err != nil || e.Generation != id.Generation || !now.Before(old.NotAfter) || old.NotAfter.Sub(now) > 7*24*time.Hour || !s.ca.NotAfter.After(old.NotAfter) {
		return nil, apperr.ErrPermissionDenied
	}
	pub, err := validateCSR(csr, id.NodeID)
	if err != nil || !pub.Equal(old.PublicKey) {
		return nil, apperr.ErrPermissionDenied
	}
	e.CSR = csr
	der, err := s.issue(e, now)
	if err != nil {
		return nil, err
	}
	if err := s.repo.Renew(ctx, e, der, now); err != nil {
		return nil, err
	}
	return der, nil
}

func (s *trust) Heartbeat(ctx context.Context, id domain.SatelliteIdentity, h domain.Heartbeat) error {
	if r := h.Runtime; r != nil {
		if r.Heap < 0 || r.Goroutines < 1 || r.Goroutines > 2147483647 || r.Lag < 0 || r.Skipped < 0 || r.Merged < 0 || r.Since.IsZero() || r.Since.After(h.Time) || !r.At.Equal(h.Time) || r.CPU != nil && (*r.CPU < 0 || *r.CPU > 1e8) {
			return apperr.ErrParamInvalid
		}
	}
	if h.FreeBytes < 0 || len(h.Gaps) > 64 {
		return apperr.ErrParamInvalid
	}
	for _, gap := range h.Gaps {
		if gap.ID == uuid.Nil || gap.TaskID == uuid.Nil || gap.ObservedAt.IsZero() || gap.ObservedAt.After(s.now().Add(30*time.Second)) {
			return apperr.ErrParamInvalid
		}
		switch gap.Capability {
		case domain.Probe, domain.Health, domain.Configuration, domain.Performance, domain.Alerts, "":
		default:
			return apperr.ErrParamInvalid
		}
		switch gap.Reason {
		case "disk_reserve", "corrupt", "rejected", "skipped", "interrupted", "oversize":
		default:
			return apperr.ErrParamInvalid
		}
	}
	if h.BootID == uuid.Nil || h.Sequence < 1 || h.QueueDepth < 0 || len(h.Version) > 64 || h.Time.IsZero() {
		return apperr.ErrParamInvalid
	}
	return s.repo.Heartbeat(ctx, id, h, s.now().UTC())
}
