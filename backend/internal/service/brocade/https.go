package brocade

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"path"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"infranexus/internal/core/secret"
	"infranexus/internal/domain"
)

type live struct {
	dial   func(context.Context, string, string) (net.Conn, error)
	paths  domain.FOSPathRepository
	cipher *secret.Cipher
	ranges []netip.Prefix
	roots  *x509.CertPool
	log    *slog.Logger
	*EndpointState
}

// EndpointState shares concurrency and failback timers without retaining job secrets.
type EndpointState struct {
	mu       sync.Mutex
	active   map[uuid.UUID]bool
	restored map[uuid.UUID]recovery
}
type recovery struct {
	version int64
	since   time.Time
}

func NewHTTPSDriver(paths domain.FOSPathRepository, cipher *secret.Cipher, networks []string, roots *x509.CertPool, log *slog.Logger) (domain.PollDriver, error) {
	return NewEndpointState().Driver(paths, cipher, networks, roots, log)
}

func NewEndpointState() *EndpointState {
	return &EndpointState{active: map[uuid.UUID]bool{}, restored: map[uuid.UUID]recovery{}}
}

func (state *EndpointState) Driver(paths domain.FOSPathRepository, cipher *secret.Cipher, networks []string, roots *x509.CertPool, log *slog.Logger) (domain.PollDriver, error) {
	d := &live{paths: paths, cipher: cipher, roots: roots, log: log.With("component", "collection.https"), EndpointState: state}
	if len(networks) == 0 || cipher == nil || paths == nil {
		return nil, errors.New("missing device access configuration")
	}
	for _, raw := range networks {
		prefix, err := netip.ParsePrefix(raw)
		if err != nil || prefix.Bits() == 0 || prefix.Masked() != prefix {
			return nil, errors.New("invalid management network")
		}
		d.ranges = append(d.ranges, prefix)
	}
	return d, nil
}

// NewRoutedDriver permits a local test harness to route traffic to an
// isolated listener. IP validation and certificate names use the original IP.
func NewRoutedDriver(paths domain.FOSPathRepository, cipher *secret.Cipher, networks []string, roots *x509.CertPool, log *slog.Logger, dial func(context.Context, string, string) (net.Conn, error)) (domain.PollDriver, error) {
	return NewEndpointState().RoutedDriver(paths, cipher, networks, roots, log, dial)
}
func (state *EndpointState) RoutedDriver(paths domain.FOSPathRepository, cipher *secret.Cipher, networks []string, roots *x509.CertPool, log *slog.Logger, dial func(context.Context, string, string) (net.Conn, error)) (domain.PollDriver, error) {
	d, err := state.Driver(paths, cipher, networks, roots, log)
	if err != nil {
		return nil, err
	}
	d.(*live).dial = dial
	return d, nil
}
func (d *live) Supports(device domain.CollectionDevice, c domain.Capability) bool {
	return domain.NativeCapability(device, c)
}

func (d *live) allowed(raw string) bool {
	ip, err := netip.ParseAddr(raw)
	if err != nil || !ip.IsGlobalUnicast() || ip.Zone() != "" {
		return false
	}
	for _, prefix := range d.ranges {
		if prefix.Contains(ip) {
			return true
		}
	}
	return false
}

func (d *live) credentials(p domain.FOSPath) (domain.AccessSecret, bool) {
	var v struct {
		ID                    uuid.UUID
		Version               int64
		Kind, Username, Value string
	}
	raw, err := d.cipher.Decrypt(p.EncryptedPayload)
	if err != nil || json.Unmarshal([]byte(raw), &v) != nil || v.ID != p.CredentialID || v.Version != p.CredentialVersion || v.Kind != p.Kind || v.Kind != "password" || v.Username == "" || v.Value == "" || strings.Contains(v.Username, ":") {
		return domain.AccessSecret{}, false
	}
	return domain.AccessSecret{Username: v.Username, Value: v.Value}, true
}

func (d *live) Collect(ctx context.Context, t domain.PollTarget) domain.PollResult {
	dev := t.Device
	if !d.Supports(dev, t.Policy.Capability) || dev.EndpointID == uuid.Nil || t.Serial == "" {
		return domain.PollResult{Failure: domain.PollUnsupported}
	}
	d.mu.Lock()
	if d.active[dev.EndpointID] {
		d.mu.Unlock()
		return domain.PollResult{Failure: domain.PollLimited, RetryAfter: time.Second}
	}
	d.active[dev.EndpointID] = true
	d.mu.Unlock()
	defer func() { d.mu.Lock(); delete(d.active, dev.EndpointID); d.mu.Unlock() }()
	paths, err := d.paths.Paths(ctx, dev)
	if err != nil {
		return domain.PollResult{Failure: domain.PollTransient}
	}
	if len(paths) == 0 || len(paths) != len(dev.AddressIDs) {
		return domain.PollResult{Failure: domain.PollForbidden}
	}
	current := 0
	for i, p := range paths {
		if dev.AddressIDs[i] != p.ID || !d.allowed(p.Address) || p.Port < 1 || p.Port > 65535 {
			return domain.PollResult{Failure: domain.PollForbidden}
		}
		if p.Current {
			current = i
		}
	}
	return d.choose(ctx, t, paths, current)
}
func (d *live) choose(ctx context.Context, t domain.PollTarget, paths []domain.FOSPath, current int) domain.PollResult {
	dev := t.Device
	if current != 0 && dev.Failback == "delayed" && !t.TestOnly {
		check := t
		check.Policy.Capability = domain.Probe
		r := d.attempt(ctx, check, paths[0], true)
		if r.Failure != domain.PollNetwork && r.Failure != domain.PollOK {
			return r
		}
		if d.recovered(dev, r.Failure == domain.PollOK) {
			d.recovered(dev, false)
			current = 0
		}
	}
	if current != 0 && dev.Failback != "immediate" {
		preferred := paths[current]
		copy(paths[1:current+1], paths[:current])
		paths[0] = preferred
	}
	var result domain.PollResult
	for i, p := range paths {
		result = d.attempt(ctx, t, p, i < len(paths)-1)
		if result.Failure != domain.PollNetwork || ctx.Err() != nil {
			break
		}
	}
	return result
}

func (d *live) recovered(dev domain.CollectionDevice, ok bool) bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	if !ok || dev.DelaySeconds == nil {
		delete(d.restored, dev.EndpointID)
		return false
	}
	r := d.restored[dev.EndpointID]
	if r.version != dev.Version || r.since.IsZero() {
		d.restored[dev.EndpointID] = recovery{dev.Version, time.Now()}
		return false
	}
	return time.Since(r.since) >= time.Duration(*dev.DelaySeconds)*time.Second
}

type session struct {
	client      *http.Client
	base, token string
	failure     domain.PollFailure
	wait        time.Duration
}

func (d *live) attempt(parent context.Context, t domain.PollTarget, p domain.FOSPath, reserve bool) (result domain.PollResult) {
	cred, ok := d.credentials(p)
	if !ok {
		return domain.PollResult{Failure: domain.PollAuth}
	}
	ctx := parent
	if end, ok := parent.Deadline(); ok && reserve {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(parent, time.Until(end)/2)
		defer cancel()
	}
	transport := &http.Transport{TLSClientConfig: &tls.Config{MinVersion: tls.VersionTLS12, RootCAs: d.roots}, TLSHandshakeTimeout: 5 * time.Second, DialContext: (&net.Dialer{Timeout: 4 * time.Second}).DialContext, MaxResponseHeaderBytes: 64 << 10}
	if d.dial != nil {
		transport.DialContext = d.dial
	}
	defer transport.CloseIdleConnections()
	s := &session{base: "https://" + net.JoinHostPort(p.Address, strconv.Itoa(p.Port)), client: &http.Client{Transport: transport, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
	if t.Device.Adapter != "brocade.fos" {
		result = d.collectEquipment(ctx, parent, t, s, cred)
		if result.Failure == domain.PollOK {
			result.AddressID = p.ID
		}
		return result
	}
	resp, err := s.call(ctx, http.MethodPost, "/rest/login", &cred)
	if err != nil {
		return domain.PollResult{Failure: s.failure, RetryAfter: s.wait}
	}
	s.token = resp.Header.Get("Authorization")
	resp.Body.Close()
	if !strings.HasPrefix(s.token, "Custom_Basic ") || len(strings.TrimSpace(strings.TrimPrefix(s.token, "Custom_Basic "))) == 0 {
		return domain.PollResult{Failure: domain.PollAuth}
	}
	defer func() {
		logout, cancel := context.WithTimeout(parent, 2*time.Second)
		defer cancel()
		reply, err := s.call(logout, http.MethodPost, "/rest/logout", nil)
		if err == nil {
			reply.Body.Close()
		} else {
			d.log.WarnContext(parent, "FOS logout failed", "event", "collection.logout_failed", "endpoint_id", t.Device.EndpointID)
		}
	}()
	result = readCapability(ctx, s, t, time.Now().UTC(), false)
	if s.failure != domain.PollOK {
		return domain.PollResult{Failure: s.failure, RetryAfter: s.wait}
	}
	if result.Failure == domain.PollOK {
		result.AddressID = p.ID
	}
	return result
}

var readPath = regexp.MustCompile("^/rest/running/brocade-[a-z0-9-]+/[a-z0-9-]+$")

func (s *session) ReadFOS(ctx context.Context, endpoint string, fid int) (json.RawMessage, error) {
	if !readPath.MatchString(endpoint) || fid < 0 || fid > 128 {
		return nil, errors.New("invalid FOS resource")
	}
	resource := endpoint
	if fid != 0 {
		resource += "?vf-id=" + strconv.Itoa(fid)
	}
	resp, err := s.call(ctx, http.MethodGet, resource, nil)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	const limit = 16 << 20
	data, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil {
		s.failure = domain.PollNetwork
		return nil, errors.New("FOS read interrupted")
	}
	var envelope struct{ Response map[string]json.RawMessage }
	if len(data) > limit || json.Unmarshal(data, &envelope) != nil {
		return nil, errors.New("invalid FOS response")
	}
	payload := envelope.Response[path.Base(endpoint)]
	if len(payload) == 0 || (payload[0] != '[' && payload[0] != '{') {
		return nil, errors.New("missing FOS response")
	}
	return payload, nil
}

func (s *session) call(ctx context.Context, method, resource string, cred *domain.AccessSecret) (*http.Response, error) {
	failed := errors.New("FOS request failed")
	req, err := http.NewRequestWithContext(ctx, method, s.base+resource, nil)
	if err != nil {
		s.failure = domain.PollForbidden
		return nil, failed
	}
	req.Header.Set("Accept", "application/yang-data+json")
	req.Header.Set("Content-Type", "application/yang-data+json")
	if cred != nil {
		req.SetBasicAuth(cred.Username, cred.Value)
	} else {
		req.Header.Set("Authorization", s.token)
	}
	return s.do(req)
}
func (s *session) do(req *http.Request) (*http.Response, error) {
	failed := errors.New("device request failed")
	resp, err := s.client.Do(req)
	if err != nil {
		s.failure = domain.PollNetwork
		var cert *tls.CertificateVerificationError
		var record tls.RecordHeaderError
		if errors.As(err, &cert) || errors.As(err, &record) {
			s.failure = domain.PollTLS
		}
		return nil, failed
	}
	switch resp.StatusCode {
	case 200, 201, 204:
		return resp, nil
	case 401:
		s.failure = domain.PollAuth
	case 403:
		s.failure = domain.PollForbidden
	case 404:
		s.failure = domain.PollUnsupported
	case 429:
		s.failure = domain.PollLimited
		retry := resp.Header.Get("Retry-After")
		if seconds, err := strconv.ParseUint(retry, 10, 32); err == nil {
			s.wait = time.Duration(seconds) * time.Second
		} else if until, err := http.ParseTime(retry); err == nil {
			s.wait = time.Until(until)
		}
	default:
		s.failure = domain.PollTransient
	}
	resp.Body.Close()
	return nil, failed
}
