package bootstrap

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net"
	"os"
	"os/exec"
	"strings"
	"sync"
	"testing"
	"time"

	"infranexus/internal/config"
)

// The parent retains a management fixture for measurement. Only the child
// accepts satellite connections. Each launch creates a new pool, migrates,
// reloads the CA and starts the real background services.
func TestCollectionRestartCycles(t *testing.T) {
	if os.Getenv("INFRANEXUS_C14") != "1" {
		t.Skip("dedicated database required")
	}
	if os.Getenv("INFRANEXUS_RESTART_CHILD") == "1" {
		var cfg config.Config
		if json.NewDecoder(os.Stdin).Decode(&cfg) != nil || cfg.App.Env != "test" || !strings.HasPrefix(cfg.Collection.SatelliteListen, "127.0.0.1:") {
			t.Fatal("invalid fixture")
		}
		app, err := NewAppContainer(&cfg, slog.New(slog.DiscardHandler))
		if err != nil {
			t.Fatal("test container")
		}
		defer app.Close()
		if err = Migrate(app.DB); err != nil {
			t.Fatal("migration")
		}
		if _, err = NewFiberApp(app); err != nil {
			t.Fatal("assembly")
		}
		app.StartBackground()
		_, _ = io.Copy(io.Discard, os.Stdin)
		return
	}
	fleetRecovery(t, 100, 5, 3)
}

func crashCenter(t *testing.T, ctx context.Context, cfg config.Config, addr, dir string) func() {
	t.Helper()
	cfg.Collection.SatelliteListen = addr
	cfg.Collection.SatelliteStateDir = dir
	cfg.Collection.SatelliteHosts = []string{"127.0.0.1"}
	cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestCollectionRestartCycles$", "-test.timeout=5m")
	cmd.Env = append(os.Environ(), "INFRANEXUS_RESTART_CHILD=1")
	input, err := cmd.StdinPipe()
	if err != nil || cmd.Start() != nil {
		t.Fatal("start center")
	}
	done := make(chan struct{})
	go func() { _ = cmd.Wait(); close(done) }()
	crash := sync.OnceFunc(func() { _ = cmd.Process.Kill(); _ = input.Close(); <-done })
	t.Cleanup(crash)
	if json.NewEncoder(input).Encode(cfg) != nil {
		t.Fatal("center configuration")
	}
	for until := time.Now().Add(15 * time.Second); time.Now().Before(until); {
		select {
		case <-done:
			t.Fatal("center exited before ready")
		case <-time.After(100 * time.Millisecond):
		}
		if conn, err := net.DialTimeout("tcp", addr, time.Second); err == nil {
			_ = conn.Close()
			return crash
		}
	}
	t.Fatal("center readiness timeout")
	return nil
}
