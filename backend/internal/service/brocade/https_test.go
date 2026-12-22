package brocade

import (
	"context"
	"crypto/x509"
	"encoding/json"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"

	"infranexus/internal/core/secret"
	"infranexus/internal/domain"
)

type testPaths []domain.FOSPath

func (p testPaths) Paths(context.Context, domain.CollectionDevice) ([]domain.FOSPath, error) {
	return p, nil
}

func TestHTTPSPaths(t *testing.T) {
	var login, logout, read atomic.Int64
	var status atomic.Int32
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Accept") != "application/yang-data+json" {
			t.Error("content negotiation")
		}
		switch r.Method + " " + r.URL.Path {
		case "POST /rest/login":
			login.Add(1)
			u, p, ok := r.BasicAuth()
			if !ok || u != "reader" || p != "sentinel" {
				t.Error("invalid login")
			}
			if code := int(status.Load()); code != 0 {
				w.Header().Set("Location", "/forbidden")
				w.Header().Set("Retry-After", "19")
				w.WriteHeader(code)
				return
			}
			w.Header().Set("Authorization", "Custom_Basic session")
		case "GET /rest/running/brocade-chassis/chassis":
			if r.Header.Get("Authorization") != "Custom_Basic session" {
				t.Error("missing session")
			}
			read.Add(1)
			_, _ = io.WriteString(w, `{"Response":{"chassis":{"serial-number":"known","product-name":"g620","vf-enabled":false}}}`)
		case "POST /rest/logout":
			if r.Header.Get("Authorization") != "Custom_Basic session" {
				t.Error("bad logout")
			}
			logout.Add(1)
		default:
			t.Error("unexpected request")
			w.WriteHeader(400)
		}
	}))
	defer srv.Close()
	roots := x509.NewCertPool()
	roots.AddCert(srv.Certificate())
	cipher, err := secret.New("unit-test-only-secret")
	if err != nil {
		t.Fatal(err)
	}
	id := uuid.New()
	data, _ := json.Marshal(map[string]any{"ID": id, "Version": 1, "Kind": "password", "Username": "reader", "Value": "sentinel"})
	token, err := cipher.Encrypt(string(data))
	if err != nil {
		t.Fatal(err)
	}
	_, port, _ := net.SplitHostPort(srv.Listener.Addr().String())
	num, _ := strconv.Atoi(port)
	a := domain.FOSPath{ID: uuid.New(), Address: "127.0.0.1", Port: num, CredentialID: id, CredentialVersion: 1, Kind: "password", EncryptedPayload: token}
	b := a
	b.ID = uuid.New()
	target := domain.PollTarget{Device: domain.CollectionDevice{Category: "fc_switch", CredentialKind: "password", Adapter: "brocade.fos", EndpointID: uuid.New(), AddressIDs: []uuid.UUID{a.ID, b.ID}, Version: 1, Failback: "sticky"}, Serial: "known", Policy: domain.PollPolicy{Capability: domain.Probe}}
	driver, err := NewHTTPSDriver(testPaths{a, b}, cipher, []string{"192.0.2.0/24"}, roots, slog.Default())
	if err != nil {
		t.Fatal(err)
	}
	d := driver.(*live)
	ctx, cancel := context.WithTimeout(t.Context(), 12*time.Second)
	defer cancel()
	if d.Collect(ctx, target).Failure != domain.PollForbidden || login.Load() != 0 {
		t.Fatal("loopback outside management networks")
	}
	// Only the transport unit test targets the local TLS server.
	closed := httptest.NewServer(nil)
	unused := closed.Listener.Addr().(*net.TCPAddr).Port
	closed.Close()
	down := a
	down.Port = unused
	if got := d.choose(ctx, target, []domain.FOSPath{down, b}, 0); got.AddressID != b.ID || got.Failure != "" {
		t.Fatalf("network fallback %s", got.Failure)
	}
	if got := d.choose(ctx, target, []domain.FOSPath{a, b}, 1); got.AddressID != b.ID {
		t.Fatal("sticky")
	}
	target.Device.Failback = "immediate"
	if got := d.choose(ctx, target, []domain.FOSPath{a, b}, 1); got.AddressID != a.ID {
		t.Fatal("immediate failback")
	}
	delay := 60
	target.Device.DelaySeconds = &delay
	target.Device.Failback = "delayed"
	if got := d.choose(ctx, target, []domain.FOSPath{a, b}, 1); got.AddressID != b.ID {
		t.Fatal("premature failback")
	}
	d.restored[target.Device.EndpointID] = recovery{1, time.Now().Add(-time.Minute)}
	if got := d.choose(ctx, target, []domain.FOSPath{a, b}, 1); got.AddressID != a.ID {
		t.Fatal("delayed failback")
	}
	target.Serial = "other"
	if got := d.choose(ctx, target, []domain.FOSPath{a, b}, 0); got.Failure != domain.PollIdentity || got.AddressID != uuid.Nil {
		t.Fatal("wrong chassis accepted")
	}
	if read.Load() != logout.Load() || read.Load() != login.Load() {
		t.Fatal("session leak")
	}
	target.Serial = "known"
	for code, want := range map[int32]domain.PollFailure{401: domain.PollAuth, 403: domain.PollForbidden, 302: domain.PollTransient, 429: domain.PollLimited} {
		status.Store(code)
		n := login.Load()
		got := d.choose(ctx, target, []domain.FOSPath{a, b}, 0)
		if got.Failure != want || login.Load() != n+1 || code == 429 && got.RetryAfter != 19*time.Second {
			t.Errorf("unexpected retry or classification for %d", code)
		}
	}
	status.Store(0)
	d.roots = x509.NewCertPool()
	if got := d.attempt(ctx, target, a, false); got.Failure != domain.PollTLS {
		t.Fatal("invalid certificate accepted")
	}
	a.CredentialVersion++
	if _, ok := d.credentials(a); ok {
		t.Fatal("stale credential accepted")
	}
}
