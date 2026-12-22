package bootstrap

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"fmt"
	"github.com/google/uuid"
	"gorm.io/gorm"
	"infranexus/internal/domain"
	"infranexus/internal/repository"
	"infranexus/internal/service/satellite"
	"net"
	"os"
	"os/exec"
	"runtime"
	"testing"
	"time"
)

func verifyRollout(t *testing.T, db *gorm.DB, id domain.SatelliteIdentity) {
	t.Helper()
	ctx := t.Context()
	actor := uuid.New()
	pub, key, _ := ed25519.GenerateKey(nil)
	ops, err := satellite.NewOperations(repository.NewOpsRepository(db), fmt.Sprintf("%x", pub))
	if err != nil {
		t.Fatal(err)
	}
	other := domain.SatelliteIdentity{NodeID: uuid.New(), Generation: 1, NotAfter: time.Now().Add(time.Hour)}
	if err = db.Exec("INSERT INTO mon_executor(id,kind,name,registration_status,public_key_fingerprint) VALUES(?,'satellite','canary','approved',?)", other.NodeID, uuid.NewString()).Error; err != nil {
		t.Fatal(err)
	}
	if err = db.Exec(`INSERT INTO mon_enrollment(id,node_id,generation,request_digest,csr,ca_fingerprint,key_fingerprint,state,requested_at,expires_at) VALUES(?,?,1,?,'x','x','x','approved',now(),now()+interval '1 hour')`, uuid.New(), other.NodeID, uuid.NewString()).Error; err != nil {
		t.Fatal(err)
	}
	data := make([]byte, 4<<20+1)
	v := domain.SatelliteRelease{Platform: "linux/amd64", Version: "3", Digest: fmt.Sprintf("%x", sha256.Sum256(data))}
	v.Signature = ed25519.Sign(key, satellite.Manifest(v))
	if ops.Act(ctx, actor, domain.OpsInput{Action: "upload", Data: []byte("changed"), Release: v, Final: true}) == nil {
		t.Fatal("digest bypass")
	}
	if err = ops.Act(ctx, actor, domain.OpsInput{Action: "upload", Data: data[:4<<20], Release: v}); err != nil {
		t.Fatal(err)
	}
	if err = ops.Act(ctx, actor, domain.OpsInput{Action: "upload", Data: data[4<<20:], Offset: 4 << 20, Release: v, Final: true}); err != nil {
		t.Fatal(err)
	}
	p, err := ops.List(ctx, 0)
	if err != nil || len(p.Releases) != 1 {
		t.Fatal("publish", err)
	}
	run := domain.OpsInput{Action: "upgrade", Release: p.Releases[0], Targets: []domain.OpsTarget{{NodeID: id.NodeID, Generation: id.Generation}, {NodeID: other.NodeID, Generation: 1}}, Canary: 1}
	if err = ops.Act(ctx, actor, run); err != nil {
		t.Fatal(err)
	}
	a, err := ops.Exchange(ctx, id, domain.OpsRequest{})
	if err != nil || len(a.Data) != 4<<20 || a.Last {
		t.Fatal("chunk", err)
	}
	for _, n := range []domain.SatelliteIdentity{id, other} {
		if x, e := ops.Exchange(ctx, n, domain.OpsRequest{}); e != nil || x.Job.ID != uuid.Nil {
			t.Fatal("reissued or premature promotion", e)
		}
	}
	q := domain.OpsRequest{ID: a.Job.ID, Offset: 4 << 20}
	if _, err = ops.Exchange(ctx, other, q); err == nil {
		t.Fatal("cross-node download")
	}
	if x, e := ops.Exchange(ctx, id, q); e != nil || !x.Last || len(x.Data) != 1 {
		t.Fatal("last chunk", e)
	}
	ack := domain.OpsRequest{ID: a.Job.ID, Result: "rolled_back", Report: domain.NodeReport{Version: "2", Mode: "running", Level: "info", Platform: "linux/amd64"}}
	for range 2 {
		if _, err = ops.Exchange(ctx, id, ack); err != nil {
			t.Fatal(err)
		}
	}
	if ops.Act(ctx, actor, domain.OpsInput{Action: "promote", Batch: a.Job.Batch}) == nil {
		t.Fatal("promoted failed canary")
	}
	if err = ops.Act(ctx, actor, domain.OpsInput{Action: "cancel", Batch: a.Job.Batch}); err != nil {
		t.Fatal(err)
	}
	if err = db.Exec("UPDATE mon_enrollment SET state='revoked' WHERE node_id=?", other.NodeID).Error; err != nil {
		t.Fatal(err)
	}
}

func TestSatelliteProcessUpgrade(t *testing.T) {
	binary := os.Getenv("INFRANEXUS_TEST_SATELLITE_BINARY")
	if binary == "" {
		t.Skip("set INFRANEXUS_TEST_SATELLITE_BINARY to the locally built worker")
	}
	data, err := os.ReadFile(binary)
	if err != nil {
		t.Fatal(err)
	}
	f, _ := pollFixture(t)
	app := f.container
	ctx, cancel := context.WithTimeout(t.Context(), 150*time.Second)
	defer cancel()
	trust, cfg, err := satellite.Center(t.TempDir()+"/center", []string{"127.0.0.1"}, repository.NewSatelliteRepository(app.DB))
	if err != nil {
		t.Fatal(err)
	}
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	pub, key, _ := ed25519.GenerateKey(nil)
	hexKey := fmt.Sprintf("%x", pub)
	ops, err := satellite.NewOperations(repository.NewOpsRepository(app.DB), hexKey)
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{})
	go func() { defer close(done); satellite.ServeOps(ctx, l, cfg, trust, app.Polls, app.Logger, ops) }()
	defer func() { cancel(); <-done }()
	dir := t.TempDir() + "/node"
	code := make(chan string, 1)
	c := satellite.Client{Address: l.Addr().String(), Directory: dir, Log: app.Logger, Pair: func(_ uuid.UUID, _, p string) error { code <- p; return nil }}
	run, stop := context.WithCancel(ctx)
	defer stop()
	ended := make(chan error, 1)
	go func() { ended <- c.Run(run) }()
	var pair string
	select {
	case pair = <-code:
	case <-time.After(6 * time.Second):
		t.Fatal("pair")
	}
	nodes, err := trust.Nodes(ctx)
	if err != nil || len(nodes) != 1 {
		t.Fatal(err)
	}
	n := nodes[0]
	actor := uuid.New()
	if _, err = trust.Approve(ctx, domain.SatelliteApproval{ActorID: actor, RequestID: n.RequestID, Name: "process", Group: "test", Networks: []string{"192.0.2.0/24"}, PairingCode: pair}); err != nil {
		t.Fatal(err)
	}
	for {
		nodes, err = trust.Nodes(ctx)
		if err != nil || ctx.Err() != nil {
			t.Fatal("enrollment", err)
		}
		if nodes[0].Online {
			break
		}
		time.Sleep(150 * time.Millisecond)
	}
	stop()
	if err = <-ended; err != nil {
		t.Fatal(err)
	}
	args := []string{"-center", c.Address, "-state", dir, "-release-key", hexKey}
	cmd := exec.CommandContext(ctx, binary, args...)
	cmd.Cancel = func() error { return cmd.Process.Signal(os.Interrupt) }
	cmd.WaitDelay = 10 * time.Second
	if err = cmd.Start(); err != nil {
		t.Fatal(err)
	}
	go func() { ended <- cmd.Wait() }()
	defer func() {
		cancel()
		select {
		case <-ended:
		case <-time.After(12 * time.Second):
			t.Error("worker shutdown")
		}
	}()
	for index, action := range []string{"upgrade", "rollback", "upgrade"} {
		in := domain.OpsInput{Action: action, Targets: []domain.OpsTarget{{NodeID: n.NodeID, Generation: n.Generation}}}
		want, version := "succeeded", "2"
		if action == "upgrade" {
			if index == 2 {
				data = []byte("invalid executable fixture")
				want = "rolled_back"
			} else {
				version = "3"
			}
			v := domain.SatelliteRelease{Platform: runtime.GOOS + "/" + runtime.GOARCH, Version: fmt.Sprint(3 + index), Digest: fmt.Sprintf("%x", sha256.Sum256(data))}
			v.Signature = ed25519.Sign(key, satellite.Manifest(v))
			for off := 0; off < len(data); off += 4 << 20 {
				end := min(off+4<<20, len(data))
				if err = ops.Act(ctx, actor, domain.OpsInput{Action: "upload", Data: data[off:end], Offset: off, Final: end == len(data), Release: v}); err != nil {
					t.Fatal(err)
				}
			}
			p, err := ops.List(ctx, 0)
			if err != nil || len(p.Releases) == 0 {
				t.Fatal(err)
			}
			in.Release = p.Releases[0]
		}
		if err = ops.Act(ctx, actor, in); err != nil {
			t.Fatal(err)
		}
		for {
			p, err := ops.List(ctx, 0)
			if err != nil || ctx.Err() != nil {
				t.Fatal(action, err)
			}
			j := p.Jobs[0]
			if j.FinishedAt != nil {
				if j.State != want || j.Report.Data().Version != version {
					t.Fatal(action, j.State, j.Report.Data())
				}
				break
			}
			select {
			case e := <-ended:
				ended <- e
				t.Fatal("process exited", e)
			case <-time.After(400 * time.Millisecond):
			}
		}
	}
}
