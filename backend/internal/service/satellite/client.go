package satellite

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"errors"
	"log/slog"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"golang.org/x/sys/unix"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials"
	"google.golang.org/grpc/status"
	"infranexus/internal/domain"
)

type Client struct {
	// Optional in-process test transport. It cannot be supplied in a job or CLI.
	DeviceRoots             *x509.CertPool
	DeviceDial              func(context.Context, string, string) (net.Conn, error)
	Version                 string
	Ready                   func()
	Supervised              bool
	ReleaseKey              ed25519.PublicKey
	ring                    *eventLog
	SyslogCert, SyslogKey   string
	Reapply                 bool
	Address, Directory, Pin string
	Pair                    func(uuid.UUID, string, string) error
	Log                     *slog.Logger
	Driver                  domain.PollDriver // Optional offline fixture injected by tests.
}
type node struct {
	CA          []byte
	Key         ed25519.PrivateKey
	Request     domain.SatelliteRequest
	RequestID   uuid.UUID
	Certificate []byte
}

func (c Client) connect(n node, cert []byte) (*grpc.ClientConn, error) {
	host, _, err := net.SplitHostPort(c.Address)
	if err != nil || host == "" {
		return nil, invalid
	}
	ca, err := x509.ParseCertificate(n.CA)
	if err != nil {
		return nil, invalid
	}
	cfg := &tls.Config{MinVersion: tls.VersionTLS13, RootCAs: roots(ca), ServerName: host}
	if cert != nil {
		cfg.Certificates = []tls.Certificate{{Certificate: [][]byte{cert}, PrivateKey: n.Key}}
	}
	return grpc.NewClient("passthrough:///"+c.Address, grpc.WithTransportCredentials(credentials.NewTLS(cfg)))
}

func (n node) verify(der []byte) (*x509.Certificate, error) {
	ca, err := x509.ParseCertificate(n.CA)
	if err != nil {
		return nil, invalid
	}
	leaf, err := x509.ParseCertificate(der)
	if err != nil || leaf.IsCA || leaf.Subject.CommonName != n.Request.NodeID.String() || !n.Key.Public().(ed25519.PublicKey).Equal(leaf.PublicKey) {
		return nil, invalid
	}
	gen, err := strconv.ParseInt(leaf.Subject.SerialNumber, 10, 64)
	if err != nil || gen <= 0 {
		return nil, invalid
	}
	_, err = leaf.Verify(x509.VerifyOptions{Roots: roots(ca), KeyUsages: []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth}})
	return leaf, err
}

func wait(ctx context.Context, d time.Duration) error {
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(d):
		return nil
	}
}

func (c *Client) enroll(ctx context.Context, path string) (node, error) {
	var n node
	err := readState(path, &n)
	if errors.Is(err, os.ErrNotExist) {
		n.CA, err = discover(ctx, c.Address, c.Pin)
		if err != nil {
			return n, err
		}
		_, n.Key, err = ed25519.GenerateKey(rand.Reader)
		if err != nil {
			return n, err
		}
		n.Request, _, err = MakeRequest(uuid.New(), n.Key, sha256.Sum256(n.CA), time.Now())
		if err != nil {
			return n, err
		}
		if err = save(path, n, true); err != nil {
			return n, err
		}
	} else if err != nil {
		return n, err
	}
	pin := sha256.Sum256(n.CA)
	if len(n.Key) != ed25519.PrivateKeySize || n.Request.CA != pin || c.Pin != "" && !strings.EqualFold(c.Pin, hex.EncodeToString(pin[:])) {
		return n, invalid
	}
	conn, err := c.connect(n, nil)
	if err != nil {
		return n, err
	}
	defer conn.Close()
	if n.RequestID == uuid.Nil && time.Since(time.Unix(n.Request.IssuedAt, 0)) > 5*time.Minute {
		if err = c.fresh(&n, path); err != nil {
			return n, err
		}
	}
	if n.RequestID == uuid.Nil {
		n.RequestID, err = call[uuid.UUID](ctx, conn, "Submit", n.Request)
		if err != nil {
			return n, err
		}
		if err = save(path, n, false); err != nil {
			return n, err
		}
	}
	shown := false
	for {
		// Signed recovery also handles a lost renewal response.
		reply, err := call[domain.CertificateReply](ctx, conn, "Claim", MakeClaim(n.RequestID, time.Now(), n.Key))
		if err != nil {
			return n, err
		}
		switch reply.State {
		case "pending":
			c.Reapply = false
			if !shown {
				if c.Pair == nil {
					return n, invalid
				}
				if err = c.Pair(n.Request.NodeID, hex.EncodeToString(pin[:]), digest(n.Request)[:12]); err != nil {
					return n, err
				}
				shown = true
			}
			if err = wait(ctx, 2*time.Second); err != nil {
				return n, err
			}
		case "approved":
			c.Reapply = false
			if _, err = n.verify(reply.Certificate); err != nil {
				return n, invalid
			}
			n.Certificate = reply.Certificate
			return n, save(path, n, false)
		case "revoked", "rejected", "expired":
			if !c.Reapply {
				return n, invalid
			}
			if err = c.fresh(&n, path); err != nil {
				return n, err
			}
			return c.enroll(ctx, path)
		default:
			return n, invalid
		}
	}
}

// A new application keeps the pinned CA and node UUID. It never reuses
// a revoked private key or imports the previous identity's delivery queue.
func (c *Client) fresh(n *node, path string) error {
	_, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return err
	}
	req, _, err := MakeRequest(n.Request.NodeID, key, n.Request.CA, time.Now())
	if err != nil {
		return err
	}
	*n = node{CA: n.CA, Key: key, Request: req}
	c.Reapply = false
	return save(path, *n, false)
}

func (c Client) Run(ctx context.Context) error {
	if err := privateDir(c.Directory); err != nil {
		return err
	}
	// The delivery index and the crash marker scan have a single owner.
	lock, err := os.OpenFile(filepath.Join(c.Directory, "node.lock"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return err
	}
	defer lock.Close()
	if err = unix.Flock(int(lock.Fd()), unix.LOCK_EX|unix.LOCK_NB); err != nil {
		return err
	}
	if c.Version == "" {
		c.Version = "2"
	}
	c.ring = &eventLog{}
	c.Log = slog.New(eventHandler{c.Log.Handler(), c.ring})
	path := filepath.Join(c.Directory, "node.json")
	boot := uuid.New()
	var existing node
	if !c.Reapply && readState(path, &existing) == nil && len(existing.Certificate) > 0 {
		pin := sha256.Sum256(existing.CA)
		if len(existing.Key) != ed25519.PrivateKeySize || existing.Request.CA != pin || c.Pin != "" && !strings.EqualFold(c.Pin, hex.EncodeToString(pin[:])) {
			return invalid
		}
		err := c.session(ctx, existing, boot, path)
		if ctx.Err() != nil {
			return nil
		}
		if errors.Is(err, restartWorker) {
			return nil
		}
		if errors.Is(err, invalid) {
			return err
		}
	}
	for ctx.Err() == nil {
		n, err := c.enroll(ctx, path)
		if err == nil {
			err = c.session(ctx, n, boot, path)
		}
		if ctx.Err() != nil {
			return nil
		}
		if errors.Is(err, restartWorker) {
			return nil
		}
		if errors.Is(err, reloadWorker) {
			continue
		}
		if errors.Is(err, invalid) {
			return invalid
		}
		if err != nil {
			c.Log.WarnContext(ctx, "Satellite connection interrupted", "event", "satellite.disconnected", "component", "satellite")
			if wait(ctx, 5*time.Second) != nil {
				return nil
			}
		}
	}
	return nil
}

func (c Client) session(ctx context.Context, n node, boot uuid.UUID, path string) error {
	leaf, err := n.verify(n.Certificate)
	if err != nil {
		return invalid
	}
	conn, err := c.connect(n, n.Certificate)
	if err != nil {
		return err
	}
	defer conn.Close()
	queue, err := openOutbox(ctx, c.Directory, n, leaf.Subject.SerialNumber)
	if err != nil {
		return err
	}
	defer queue.db.Close()
	ctx, cancel := context.WithCancel(ctx)
	worker := newWorker(c, conn)
	worker.queue = queue
	worker.wake = make(chan struct{}, 1)
	worker.wg.Go(func() { worker.transmit(ctx) })
	defer worker.wg.Wait()
	defer cancel()
	worker.nodeID = n.Request.NodeID
	worker.notAfter = leaf.NotAfter
	worker.leases, err = queue.leases(ctx, time.Now())
	if err != nil {
		return err
	}
	ctrl, err := loadControl(c.Directory)
	if err != nil {
		cancel()
		worker.wg.Wait()
		return invalid
	}
	generation, _ := strconv.ParseInt(leaf.Subject.SerialNumber, 10, 64)
	if ctrl.Node != n.Request.NodeID || ctrl.Generation != generation {
		ctrl = localControl{Node: n.Request.NodeID, Generation: generation, Mode: "running", Level: "info"}
	}
	c.ring.level.Set(map[string]slog.Level{"debug": slog.LevelDebug, "info": slog.LevelInfo, "warn": slog.LevelWarn, "error": slog.LevelError}[ctrl.Level])
	if ctrl.Mode != "stopped" {
		worker.wg.Go(func() { worker.receive(ctx, conn) })
	}
	nextHeartbeat := time.Time{}
	for ctx.Err() == nil {
		now := time.Now()
		if !now.Before(leaf.NotAfter) {
			return invalid
		}
		rows, err := call[[]domain.SatelliteAssignment](ctx, conn, "SyncAssignments", empty{})
		if err == nil {
			err = worker.sync(ctx, rows, now)
		}
		online := err == nil
		if err != nil {
			if !disconnected(err) {
				if status.Code(err) == codes.Unauthenticated {
					if e := queue.saveLeases(context.WithoutCancel(ctx), snapshot{}); e != nil {
						return e
					}
				}
				return err
			}
			rows = nil
		}
		assigned, until, err := worker.usable(ctx, rows, time.Now())
		if err != nil {
			return err
		}
		if online && !now.Before(nextHeartbeat) {
			if time.Until(leaf.NotAfter) <= 7*24*time.Hour {
				req, _, err := MakeRequest(n.Request.NodeID, n.Key, n.Request.CA, now)
				if err != nil {
					return err
				}
				der, err := call[[]byte](ctx, conn, "Renew", req.CSR)
				if err != nil {
					return err
				}
				renewed, err := n.verify(der)
				if err != nil || !renewed.NotAfter.After(leaf.NotAfter) || renewed.Subject.SerialNumber != leaf.Subject.SerialNumber {
					return invalid
				}
				n.Certificate = der
				return save(path, n, false)
			}

			if err = worker.heartbeat(ctx, boot, until); err == nil {
				c.Log.DebugContext(ctx, "Satellite heartbeat accepted", "event", "satellite.heartbeat", "component", "satellite")
				e := worker.control(ctx, &ctrl)
				if errors.Is(e, invalid) || errors.Is(e, restartWorker) || errors.Is(e, reloadWorker) {
					return e
				}
				if e != nil {
					c.Log.WarnContext(ctx, "Satellite operation exchange unavailable", "component", "satellite", "event", "satellite.control_unavailable")
				}
			} else if !disconnected(err) {
				return err
			}
			nextHeartbeat = now.Add(10 * time.Second)
		}
		if ctrl.Mode != "running" || ctrl.Switch != "" {
			assigned = nil
		}
		if err = worker.tick(ctx, assigned); err != nil {
			return err
		}
		if wait(ctx, time.Second) != nil {
			return nil
		}
	}
	return nil
}
