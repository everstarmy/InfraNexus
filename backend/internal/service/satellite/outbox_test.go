package satellite

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"github.com/google/uuid"
	"infranexus/internal/domain"
)

func newTestNode(t *testing.T) node {
	t.Helper()
	_, k, e := ed25519.GenerateKey(rand.Reader)
	if e != nil {
		t.Fatal(e)
	}
	return node{Key: k, Request: domain.SatelliteRequest{NodeID: uuid.New(), CA: sha256.Sum256([]byte("fixture"))}}
}
func testQueue(t *testing.T, dir string, n node, g string) *outbox {
	t.Helper()
	q, e := openOutbox(t.Context(), dir, n, g)
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() { q.db.Close() })
	return q
}
func accepted(_ context.Context, b []domain.SatelliteUpload) ([]receipt, error) {
	var out []receipt
	for _, u := range b {
		raw, err := json.Marshal(u)
		if err != nil {
			return nil, err
		}
		h := sha256.Sum256(raw)
		out = append(out, receipt{u.TaskID, hex.EncodeToString(h[:]), "accepted"})
	}
	return out, nil
}
func TestOutboxRecovery(t *testing.T) {
	ctx := t.Context()
	dir := t.TempDir()
	n := newTestNode(t)
	q := testQueue(t, dir, n, "1")
	for range 3 {
		u := domain.SatelliteUpload{TaskID: uuid.New(), Result: domain.PollResult{Events: []domain.FOSLogEntry{{Message: "private-event-sentinel"}}}}
		if err := q.put(ctx, u, domain.Alerts); err != nil {
			t.Fatal(err)
		}
	}
	path := q.file(q.tails[domain.Alerts])
	data, err := os.ReadFile(path)
	if err != nil || bytes.Contains(data, []byte("private-event-sentinel")) || bytes.Count(data, []byte("\n")) != 3 {
		t.Fatal("bad encrypted segment")
	}
	if count, err := testQueue(t, dir, n, "2").depth(ctx); err != nil || count != 0 {
		t.Fatal("generation leak")
	}
	lost := errors.New("lost ack")
	if _, err = q.deliver(ctx, func(context.Context, []domain.SatelliteUpload) ([]receipt, error) { return nil, lost }); !errors.Is(err, lost) {
		t.Fatal("missing retry")
	}
	if _, err = q.db.Exec("DELETE FROM messages"); err != nil {
		t.Fatal(err)
	}
	q.db.Close()
	q = testQueue(t, dir, n, "1")
	if count, err := q.depth(ctx); err != nil || count != 3 {
		t.Fatal("index recovery", err)
	}
	if _, err = q.deliver(ctx, func(c context.Context, b []domain.SatelliteUpload) ([]receipt, error) {
		a, e := accepted(c, b)
		a[1].Digest = "bad"
		return a, e
	}); !errors.Is(err, invalid) {
		t.Fatal("accepted wrong digest")
	}
	if _, err = q.deliver(ctx, func(c context.Context, b []domain.SatelliteUpload) ([]receipt, error) {
		if len(b) != 3 {
			t.Fatal("partial bad ACK")
		}
		a, e := accepted(c, b)
		a[1].Status = "retry"
		return a, e
	}); err == nil {
		t.Fatal("missing retry")
	}
	if _, err = os.Stat(path); err != nil {
		t.Fatal("early segment deletion")
	}
	if count, err := q.depth(ctx); err != nil || count != 1 {
		t.Fatal("partial receipt")
	}
	if _, err = q.deliver(ctx, accepted); err != nil {
		t.Fatal(err)
	}
	if _, err = os.Stat(path); !os.IsNotExist(err) {
		t.Fatal("acked segment retained")
	}
}
func TestReserveAndGaps(t *testing.T) {
	ctx := t.Context()
	q := testQueue(t, t.TempDir(), newTestNode(t), "1")
	q.free = func(string) (int64, error) { return q.reserve - 1, nil }
	for _, c := range []domain.Capability{domain.Performance, domain.Alerts, domain.Health, domain.Configuration} {
		if err := q.put(ctx, domain.SatelliteUpload{TaskID: uuid.New()}, c); err != nil {
			t.Fatal(err)
		}
	}
	if count, e := q.depth(ctx); e != nil || count != 3 {
		t.Fatal("disk priority", count, e)
	}
	if err := os.WriteFile(q.file(q.tails[domain.Health]), []byte("broken"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := q.deliver(ctx, func(c context.Context, b []domain.SatelliteUpload) ([]receipt, error) {
		a, e := accepted(c, b)
		a[0].Status = "rejected"
		return a, e
	}); err != nil {
		t.Fatal(err)
	}
	var gaps int
	if err := q.db.QueryRow("SELECT count(distinct reason) FROM gaps").Scan(&gaps); err != nil || gaps != 3 {
		t.Fatal("missing gaps", gaps, err)
	}
}

func TestCrashRecovery(t *testing.T) {
	ctx := t.Context()
	if dir := os.Getenv("INFRANEXUS_C06_CRASH_CHILD"); dir != "" {
		var n node
		if err := readState(filepath.Join(dir, "node.json"), &n); err != nil {
			t.Fatal(err)
		}
		q := testQueue(t, dir, n, "1")
		if err := q.put(ctx, domain.SatelliteUpload{TaskID: uuid.New()}, domain.Health); err != nil {
			t.Fatal(err)
		}
		if _, err := q.db.Exec("INSERT INTO executing VALUES(?,'performance')", uuid.NewString()); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "ready"), nil, 0600); err != nil {
			t.Fatal(err)
		}
		time.Sleep(15 * time.Second)
		return
	}
	dir := t.TempDir()
	n := newTestNode(t)
	if err := save(filepath.Join(dir, "node.json"), n, true); err != nil {
		t.Fatal(err)
	}
	cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestCrashRecovery$")
	cmd.Env = append(os.Environ(), "INFRANEXUS_C06_CRASH_CHILD="+dir)
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	until := time.Now().Add(10 * time.Second)
	for {
		if _, err := os.Stat(filepath.Join(dir, "ready")); err == nil {
			break
		}
		if time.Now().After(until) {
			t.Fatal("child not ready")
		}
		time.Sleep(20 * time.Millisecond)
	}
	if err := cmd.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	if cmd.Wait() == nil {
		t.Fatal("child survived")
	}
	q := testQueue(t, dir, n, "1")
	if count, e := q.depth(ctx); e != nil || count != 1 {
		t.Fatal("lost committed message")
	}
	var count int
	if err := q.db.QueryRow("SELECT count(*) FROM gaps WHERE reason='interrupted'").Scan(&count); err != nil || count != 1 {
		t.Fatal("lost crash gap")
	}
}

func TestLeaseAndPathRestart(t *testing.T) {
	ctx := t.Context()
	dir := t.TempDir()
	n := newTestNode(t)
	q := testQueue(t, dir, n, "1")
	now := time.Now().UTC()
	d := domain.CollectionDevice{EndpointID: uuid.New(), Version: 7}
	a, b := uuid.New(), uuid.New()
	job := domain.SatelliteJob{SessionKey: "private-session-sentinel", Paths: []domain.FOSPath{{ID: a, Current: true}, {ID: b}}, Target: domain.PollTarget{Device: d}}
	v := cached{Assignment: domain.SatelliteAssignment{Fingerprint: "binding", ValidUntil: now.Add(time.Hour)}, Lease: domain.SatelliteLease{Token: "proof", IssuedAt: now, ValidUntil: now.Add(time.Hour), Job: job}}
	if err := q.checkpoint(ctx, now); err != nil {
		t.Fatal(err)
	}
	if err := q.saveLeases(ctx, snapshot{"binding": v}); err != nil {
		t.Fatal(err)
	}
	var stored string
	if err := q.db.QueryRow("SELECT v FROM cache WHERE k='leases'").Scan(&stored); err != nil || bytes.Contains([]byte(stored), []byte(job.SessionKey)) {
		t.Fatal("unsealed credentials")
	}
	if err := q.remember(ctx, d, b); err != nil {
		t.Fatal(err)
	}
	q.db.Close()
	q = testQueue(t, dir, n, "1")
	rows, err := q.leases(ctx, now.Add(time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	w := worker{queue: q, leases: rows}
	active, limit, err := w.usable(ctx, nil, now.Add(time.Minute))
	if err != nil || len(active) != 1 || limit == nil || !limit.Equal(v.Lease.ValidUntil) {
		t.Fatal("lease extended on restart")
	}
	if err = q.preferred(ctx, &job); err != nil || job.Paths[0].Current || !job.Paths[1].Current {
		t.Fatal("lost fallback address")
	}
	job.Target.Device.Version++
	job.Paths[0].Current = true
	job.Paths[1].Current = false
	if err = q.preferred(ctx, &job); err != nil || !job.Paths[0].Current || job.Paths[1].Current {
		t.Fatal("stale address reused")
	}
	if _, _, err = w.usable(ctx, nil, now); !errors.Is(err, invalid) {
		t.Fatal("clock rollback allowed")
	}
	if active, _, err = w.usable(ctx, nil, v.Lease.ValidUntil); err != nil || len(active) > 0 {
		t.Fatal("expired lease used")
	}
}

func TestPassiveOfflineQueue(t *testing.T) {
	ctx := t.Context()
	dir := t.TempDir()
	n := newTestNode(t)
	q := testQueue(t, dir, n, "1")
	u := domain.SatelliteUpload{TaskID: uuid.New(), Lease: "test-lease", Passive: &domain.PassivePacket{Source: "192.0.2.1", Received: time.Now().UTC(), Sample: domain.PassiveSample{Kind: "inform", OID: "1.2.3"}}}
	q.free = func(string) (int64, error) { return 0, nil }
	if err := q.put(ctx, u, domain.Alerts); err == nil {
		t.Fatal("disk failure must prevent ACK")
	}
	q.free = diskFree
	u.TaskID = uuid.New()
	if err := q.put(ctx, u, domain.Alerts); err != nil {
		t.Fatal(err)
	}
	q.db.Close()
	q = testQueue(t, dir, n, "1")
	sent := false
	_, err := q.deliver(ctx, func(c context.Context, rows []domain.SatelliteUpload) ([]receipt, error) {
		if len(rows) != 1 || rows[0].Passive == nil || rows[0].Passive.Sample.Kind != "inform" || rows[0].TaskID != u.TaskID {
			t.Fatal("lost passive sample")
		}
		sent = true
		return accepted(c, rows)
	})
	if err != nil || !sent {
		t.Fatal("redelivery failed", err)
	}
}

// Exercise real encrypted segment rotation without exhausting the host.
// The injected free space is the only simulated filesystem measurement.
func TestOutboxPressureCycles(t *testing.T) {
	if os.Getenv("INFRANEXUS_C14") != "1" {
		t.Skip("dedicated disk pressure run")
	}
	ctx := t.Context()
	dir := t.TempDir()
	n := newTestNode(t)
	q := testQueue(t, dir, n, "1")
	payload := string(bytes.Repeat([]byte("x"), 256<<10))
	for cycle := 1; cycle <= 3; cycle++ {
		pending := map[uuid.UUID]bool{}
		put := func(cap domain.Capability, retain bool) {
			t.Helper()
			u := domain.SatelliteUpload{TaskID: uuid.New(), Result: domain.PollResult{Events: []domain.FOSLogEntry{{Message: payload}}}}
			if err := q.put(ctx, u, cap); err != nil {
				t.Fatal(err)
			}
			if retain {
				pending[u.TaskID] = true
			}
		}
		for range 100 {
			put(domain.Performance, true)
		}
		parts, err := filepath.Glob(filepath.Join(q.dir, "*.seg"))
		if err != nil || len(parts) < 2 {
			t.Fatal("rotation", len(parts))
		}
		q.free = func(string) (int64, error) { return q.reserve - 1, nil }
		put(domain.Performance, false)
		for _, c := range []domain.Capability{domain.Alerts, domain.Configuration, domain.Health} {
			put(c, true)
		}
		q.free = func(string) (int64, error) { return q.reserve / 2, nil }
		put(domain.Alerts, false)
		if err = q.db.Close(); err != nil {
			t.Fatal(err)
		}
		q = testQueue(t, dir, n, "1")
		var gaps int
		if err = q.db.QueryRow("SELECT count(*) FROM gaps WHERE reason='disk_reserve'").Scan(&gaps); err != nil || gaps != cycle*2 {
			t.Fatal("gap count", gaps, err)
		}
		if count, err := q.depth(ctx); err != nil || int(count) != len(pending) {
			t.Fatal("restored queue", count, err)
		}
		put(domain.Performance, true)
		for len(pending) > 0 {
			more, err := q.deliver(ctx, func(ctx context.Context, uploads []domain.SatelliteUpload) ([]receipt, error) {
				for _, u := range uploads {
					if !pending[u.TaskID] {
						t.Fatal("duplicate delivery")
					}
					delete(pending, u.TaskID)
				}
				return accepted(ctx, uploads)
			})
			if err != nil || !more {
				t.Fatal("drain", err)
			}
		}
		parts, err = filepath.Glob(filepath.Join(q.dir, "*.seg"))
		if err != nil || len(parts) != 0 {
			t.Fatal("unreclaimed segments", len(parts))
		}
		if count, err := q.depth(ctx); err != nil || count != 0 {
			t.Fatal("pending after drain", count)
		}
		t.Logf("pressure cycle=%d delivered=104 cumulative_gaps=%d segments_remaining=%d", cycle, gaps, len(parts))
	}
}
