package bootstrap

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"log/slog"
	"math/big"
	"net"
	"net/netip"
	"testing"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"infranexus/internal/config"
	"infranexus/internal/core/logger"
	"infranexus/internal/domain"
	"infranexus/internal/repository"
	"infranexus/internal/service/satellite"
	"infranexus/internal/testdb"
)

func satelliteHandshake(t *testing.T, ca *x509.Certificate, caKey ed25519.PrivateKey, cert []byte, key ed25519.PrivateKey) tls.ConnectionState {
	t.Helper()
	now := time.Now()
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := &x509.Certificate{SerialNumber: big.NewInt(2), DNSNames: []string{"center.test"}, NotBefore: now.Add(-time.Minute), NotAfter: now.Add(time.Hour), ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}, KeyUsage: x509.KeyUsageDigitalSignature}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, ca, pub, caKey)
	if err != nil {
		t.Fatal(err)
	}
	roots := x509.NewCertPool()
	roots.AddCert(ca)
	a, b := net.Pipe()
	defer a.Close()
	defer b.Close()
	server := tls.Server(a, &tls.Config{MinVersion: tls.VersionTLS13, ClientAuth: tls.RequireAndVerifyClientCert, ClientCAs: roots, Certificates: []tls.Certificate{{Certificate: [][]byte{der}, PrivateKey: priv}}})
	client := tls.Client(b, &tls.Config{MinVersion: tls.VersionTLS13, ServerName: "center.test", RootCAs: roots, Certificates: []tls.Certificate{{Certificate: [][]byte{cert}, PrivateKey: key}}})
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- server.HandshakeContext(ctx) }()
	if err := client.HandshakeContext(ctx); err != nil {
		t.Fatal(err)
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	return server.ConnectionState()
}

func TestSatelliteTrust(t *testing.T) {
	ctx := t.Context()
	db, err := gorm.Open(testdb.Dialector(t), &gorm.Config{Logger: logger.NewGORM(slog.Default(), config.SQLLogConfig{Level: "silent"}, "postgres")})
	if err != nil {
		t.Fatal(err)
	}
	migrateTestDatabaseThrough(t, db, "20261217_v50_collection_observations")
	if err := db.Exec("CREATE TABLE mon_enrollment_current(blocker integer)").Error; err != nil {
		t.Fatal(err)
	}
	if Migrate(db) == nil || db.Migrator().HasTable("mon_enrollment") {
		t.Fatal("partial v51 survived")
	}
	if err := db.Exec("DROP TABLE mon_enrollment_current").Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec("CREATE TABLE mon_remote_queue(blocker integer)").Error; err != nil {
		t.Fatal(err)
	}
	if Migrate(db) == nil || db.Migrator().HasColumn("mon_executor", "boot_id") || !db.Migrator().HasTable("mon_enrollment") {
		t.Fatal("v52 rollback failed")
	}
	if err := db.Exec("DROP TABLE mon_remote_queue").Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec("CREATE TABLE mon_gap_recent(blocker integer)").Error; err != nil {
		t.Fatal(err)
	}
	if Migrate(db) == nil || db.Migrator().HasTable("mon_collection_gap") || db.Migrator().HasColumn("mon_enrollment", "lease_hours") {
		t.Fatal("v53 rollback failed")
	}
	if err := db.Exec("DROP TABLE mon_gap_recent").Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec("CREATE TABLE mon_observed_config_at(blocker integer)").Error; err != nil {
		t.Fatal(err)
	}
	if Migrate(db) == nil || db.Migrator().HasTable("mon_observed_config") {
		t.Fatal("mon_observed_config migration did not roll back")
	}
	if err := db.Exec("DROP TABLE mon_observed_config_at").Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec("CREATE TABLE mon_hardware_at(blocker integer)").Error; err != nil {
		t.Fatal(err)
	}
	if Migrate(db) == nil || db.Migrator().HasTable("mon_hardware_history") {
		t.Fatal("hardware migration did not roll back")
	}
	if err := db.Exec("DROP TABLE mon_hardware_at").Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec("CREATE TABLE mon_passive_receipt_at(blocker integer)").Error; err != nil {
		t.Fatal(err)
	}
	if Migrate(db) == nil || db.Migrator().HasTable("mon_passive_policy") {
		t.Fatal("passive migration did not roll back")
	}
	if err := db.Exec("DROP TABLE mon_passive_receipt_at").Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec("CREATE TABLE mon_incident_dispatch(blocker integer)").Error; err != nil {
		t.Fatal(err)
	}
	if Migrate(db) == nil || db.Migrator().HasTable("mon_incident") {
		t.Fatal("incident migration did not roll back")
	}
	if err := db.Exec("DROP TABLE mon_incident_dispatch").Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec("CREATE TABLE mon_incident_due(blocker integer)").Error; err != nil {
		t.Fatal(err)
	}
	if Migrate(db) == nil || db.Migrator().HasTable("mon_incident_delivery") {
		t.Fatal("delivery migration did not roll back")
	}
	if err := db.Exec("DROP TABLE mon_incident_due").Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec("CREATE TABLE mon_forward_pending(blocker integer)").Error; err != nil {
		t.Fatal(err)
	}
	if Migrate(db) == nil || db.Migrator().HasTable("mon_forward_route") {
		t.Fatal("forward migration did not roll back")
	}
	if err := db.Exec("DROP TABLE mon_forward_pending").Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec("ALTER TABLE mon_executor ADD COLUMN queue_delta bigint").Error; err != nil {
		t.Fatal(err)
	}
	if Migrate(db) == nil || db.Migrator().HasColumn("mon_executor", "backlog_since") {
		t.Fatal("diagnostics migration did not roll back")
	}
	if err := db.Exec("ALTER TABLE mon_executor DROP COLUMN queue_delta").Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec("CREATE TABLE mon_operation_active(blocker integer)").Error; err != nil {
		t.Fatal(err)
	}
	if Migrate(db) == nil || db.Migrator().HasTable("mon_release") {
		t.Fatal("operations rollback")
	}
	if err := db.Exec("DROP TABLE mon_operation_active").Error; err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := Migrate(db); err != nil {
			t.Fatal(err)
		}
	}
	now := time.Now().UTC().Truncate(time.Second)
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	ca := &x509.Certificate{SerialNumber: big.NewInt(1), IsCA: true, BasicConstraintsValid: true, NotBefore: now.Add(-time.Hour), NotAfter: now.Add(60 * 24 * time.Hour), KeyUsage: x509.KeyUsageCertSign}
	raw, err := x509.CreateCertificate(rand.Reader, ca, ca, pub, priv)
	if err != nil {
		t.Fatal(err)
	}
	ca, err = x509.ParseCertificate(raw)
	if err != nil {
		t.Fatal(err)
	}
	repo := repository.NewSatelliteRepository(db)
	svc, err := satellite.New(repo, ca, priv, func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	_, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	node := uuid.New()
	req, code, err := satellite.MakeRequest(node, key, sha256.Sum256(raw), now)
	if err != nil {
		t.Fatal(err)
	}
	bad := req
	bad.Nonce = uuid.New()
	if _, err := svc.Submit(ctx, bad); err == nil {
		t.Fatal("modified proof accepted")
	}
	bad = req
	bad.CA = [32]byte{}
	if _, err := svc.Submit(ctx, bad); err == nil {
		t.Fatal("wrong center pin")
	}
	request, err := svc.Submit(ctx, req)
	if err != nil {
		t.Fatal(err)
	}
	if again, err := svc.Submit(ctx, req); err != nil || request != again {
		t.Fatal("duplicate request not idempotent")
	}
	if _, err := repo.Active(ctx, node); err == nil {
		t.Fatal("pending node has access")
	}
	approval := domain.SatelliteApproval{ActorID: uuid.New(), RequestID: request, Name: "隔离区", Group: "test", Networks: []string{"192.0.2.0/24"}, PairingCode: "wrong"}
	if _, err := svc.Approve(ctx, approval); err == nil {
		t.Fatal("incorrect pairing accepted")
	}
	approval.PairingCode = code
	cert, err := svc.Approve(ctx, approval)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Approve(ctx, approval); err == nil {
		t.Fatal("signed twice")
	}
	peer := satelliteHandshake(t, ca, priv, cert, key)
	id, err := svc.Authenticate(ctx, peer)
	if err != nil || id.NodeID != node || id.Generation != 1 || !id.Allows(netip.MustParseAddr("192.0.2.6")) || id.Allows(netip.MustParseAddr("198.51.100.2")) {
		t.Fatalf("invalid identity or scope: %v", err)
	}
	verifyRollout(t, db, id)
	original := now
	now = original.Add(31 * 24 * time.Hour)
	if _, err := svc.Authenticate(ctx, peer); err == nil {
		t.Fatal("active expired leaf accepted")
	}
	now = original
	h := domain.Heartbeat{Sequence: 1, BootID: uuid.New(), Time: now, Version: "test"}
	if err = svc.Heartbeat(ctx, id, h); err != nil {
		t.Fatal(err)
	}
	if err = svc.Heartbeat(ctx, id, h); err == nil {
		t.Fatal("duplicate heartbeat")
	}

	for index, depth := range []int64{4, 12, 3, 0, 2, 5} {
		now = now.Add(10 * time.Second)
		if index == 5 {
			now = now.Add(40 * time.Second)
		}
		h.Sequence++
		h.QueueDepth = depth
		h.Time = now.Add(time.Second)
		if err = svc.Heartbeat(ctx, id, h); err != nil {
			t.Fatal(err)
		}
		rows, err := svc.Nodes(ctx)
		if err != nil || len(rows) == 0 {
			t.Fatal(err)
		}
		var found bool
		for _, n := range rows {
			if n.NodeID == id.NodeID {
				found = true
				if n.ClockOffsetMS == nil || *n.ClockOffsetMS != 1000 || (n.BacklogSince == nil) != (depth == 0) {
					t.Fatal("heartbeat diagnostics", index)
				}
				if index == 1 && (n.QueueDelta == nil || *n.QueueDelta != 8 || now.Sub(*n.BacklogSince) != 10*time.Second) {
					t.Fatal("growing queue")
				}
				if index == 2 && (n.QueueDelta == nil || *n.QueueDelta != -9) {
					t.Fatal("draining queue")
				}
				if index == 5 && (n.QueueDelta != nil || !n.BacklogSince.Equal(now)) {
					t.Fatal("heartbeat gap")
				}
			}
		}
		if !found {
			t.Fatal("node not found")
		}
	}
	h.Runtime = &domain.NodeRuntime{Heap: 128, Goroutines: 5, Lag: -1, Since: now, At: now}
	h.Sequence++
	h.Time = now
	if svc.Heartbeat(ctx, id, h) == nil {
		t.Fatal("negative runtime accepted")
	}
	for j := range 34 {
		now = now.Add(10 * time.Second)
		h.Time = now
		h.Sequence++
		h.QueueDepth = int64(80 - j)
		h.Runtime.At = now
		h.Runtime.Lag = 42
		if err = svc.Heartbeat(ctx, id, h); err != nil {
			t.Fatal(err)
		}
	}
	snapshot := func() domain.OverviewSnapshot {
		s, e := repository.NewCollectionOverviewRepository(db).Snapshot(ctx, domain.OverviewQuery{Minutes: 60}, now.Add(-time.Hour), now)
		if e != nil {
			t.Fatal(e)
		}
		return s
	}
	if s := snapshot(); len(s.Samples) != 31 || s.Samples[0].Depth != 77 || s.Samples[30].Lag != 42 {
		t.Fatal("runtime retention", len(s.Samples))
	}
	now = now.Add(time.Second)
	h.BootID = uuid.New()
	h.Sequence++
	h.Runtime.At = now
	h.Time = now
	if err = svc.Heartbeat(ctx, id, h); err != nil || len(snapshot().Samples) != 1 {
		t.Fatal("boot boundary", err)
	}
	if _, err := svc.Renew(ctx, id, req.CSR); err == nil {
		t.Fatal("premature renewal")
	}
	now = original.Add(24 * 24 * time.Hour)
	if _, err := svc.Renew(ctx, id, []byte("invalid")); err == nil {
		t.Fatal("invalid renewal")
	}
	renewed, err := svc.Renew(ctx, id, req.CSR)
	if err != nil {
		t.Fatal(err)
	}
	leaf, err := x509.ParseCertificate(renewed)
	if err != nil || !leaf.NotAfter.After(peer.PeerCertificates[0].NotAfter) {
		t.Fatal("expiry unchanged")
	}
	if _, err := svc.Authenticate(ctx, peer); err == nil {
		t.Fatal("old leaf retained access")
	}

	now = now.Add(31 * 24 * time.Hour)
	if _, err := svc.Authenticate(ctx, peer); err == nil {
		t.Fatal("expired cert accepted")
	}
	now = original
	if err := svc.Revoke(ctx, approval.ActorID, node, id.Generation); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Authenticate(ctx, peer); err == nil {
		t.Fatal("revoked connection retained access")
	}
	if _, err := svc.Submit(ctx, req); err == nil {
		t.Fatal("old request replayed")
	}
	second, code, err := satellite.MakeRequest(node, key, sha256.Sum256(raw), now)
	if err != nil {
		t.Fatal(err)
	}
	approval.RequestID, err = svc.Submit(ctx, second)
	if err != nil {
		t.Fatal(err)
	}
	approval.PairingCode = code
	cert, err = svc.Approve(ctx, approval)
	if err != nil {
		t.Fatal(err)
	}
	current, err := svc.Authenticate(ctx, satelliteHandshake(t, ca, priv, cert, key))
	if err != nil || current.Generation != 2 {
		t.Fatal("reenrollment did not advance generation")
	}
	if _, err := svc.Authenticate(ctx, peer); err == nil {
		t.Fatal("old generation still active")
	}
}
