package satellite

import (
	"crypto/ed25519"
	"crypto/sha256"
	"fmt"
	"github.com/google/uuid"
	"infranexus/internal/domain"
	"os"
	"testing"
)

func TestReleaseIsolation(t *testing.T) {
	dir := t.TempDir()
	n := newTestNode(t)
	ctx := t.Context()
	q := testQueue(t, dir, n, "1")
	u := domain.SatelliteUpload{TaskID: uuid.New(), Result: domain.PollResult{Events: []domain.FOSLogEntry{{Message: "pending"}}}}
	if err := q.put(ctx, u, domain.Alerts); err != nil {
		t.Fatal(err)
	}
	if err := q.db.Close(); err != nil {
		t.Fatal(err)
	}
	pub, key, _ := ed25519.GenerateKey(nil)
	b := []byte("offline test bytes")
	v := domain.SatelliteRelease{Version: "3", Platform: platform(), Digest: fmt.Sprintf("%x", sha256.Sum256(b))}
	v.Signature = ed25519.Sign(key, Manifest(v))
	wrong := v
	wrong.Version = "4"
	if stage(dir, pub, wrong, b) == nil || stage(dir, pub, v, []byte("changed")) == nil {
		t.Fatal("tamper accepted")
	}
	wrong.Platform = "linux/amd64"
	if wrong.Platform == platform() {
		wrong.Platform = "darwin/arm64"
	}
	wrong.Signature = ed25519.Sign(key, Manifest(wrong))
	if stage(dir, pub, wrong, b) == nil {
		t.Fatal("wrong architecture")
	}
	if err := stage(dir, pub, v, b); err != nil {
		t.Fatal(err)
	}
	if _, err := verifiedPath(dir, "initial", pub, &v); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(slot(dir, &v), []byte("damaged"), 0700); err != nil {
		t.Fatal(err)
	}
	if _, err := verifiedPath(dir, "initial", pub, &v); err == nil {
		t.Fatal("damaged executable accepted")
	}
	restored := testQueue(t, dir, n, "1")
	if count, err := restored.depth(ctx); err != nil || count != 1 {
		t.Fatal("pending queue lost", err)
	}
	if _, err := restored.deliver(ctx, accepted); err != nil {
		t.Fatal(err)
	}
	if count, err := restored.depth(ctx); err != nil || count != 0 {
		t.Fatal("pending segment not acknowledged", err)
	}
}
