package satellite

import (
	"bytes"
	"context"
	"log/slog"
	"net"
	"strings"
	"testing"
	"time"

	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"infranexus/internal/domain"
)

type unreachableRepository struct{ domain.SatelliteRepository }
type unreachablePolls struct{ domain.RemotePollService }

func TestDiscoveryAndAnonymousBoundary(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
	defer cancel()
	serve := func(dir string) string {
		trust, cfg, err := Center(dir, []string{"127.0.0.1"}, unreachableRepository{})
		if err != nil {
			t.Fatal(err)
		}
		listener, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		done := make(chan struct{})
		go func() { defer close(done); Serve(ctx, listener, cfg, trust, unreachablePolls{}, slog.Default()) }()
		t.Cleanup(func() { cancel(); <-done })
		return listener.Addr().String()
	}
	dir := t.TempDir() + "/private"
	addr := serve(dir)
	if _, err := discover(ctx, addr, strings.Repeat("a", 64)); err == nil {
		t.Fatal("ignored CA pin")
	}
	der, err := discover(ctx, addr, "")
	if err != nil {
		t.Fatal(err)
	}
	same, err := discover(ctx, serve(dir), "")
	if err != nil || !bytes.Equal(same, der) {
		t.Fatal("authority changed on restart")
	}
	conn, err := (Client{Address: addr}).connect(node{CA: der}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	for _, method := range []string{"Operate", "SyncAssignments", "Heartbeat", "Renew", "Begin", "Lease", "UploadBatch"} {
		if _, err := call[empty](ctx, conn, method, empty{}); status.Code(err) != codes.Unauthenticated {
			t.Fatalf("%s accepted anonymous caller: %v", method, err)
		}
	}
	other := serve(t.TempDir() + "/private")
	changed, err := (Client{Address: other}).connect(node{CA: der}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer changed.Close()
	if _, err := call[empty](ctx, changed, "Heartbeat", empty{}); status.Code(err) != codes.Unavailable {
		t.Fatal("trusted replaced CA")
	}
}
