package passive

import (
	"context"
	"log/slog"
	"net"
	"net/netip"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"github.com/google/uuid"
	"infranexus/internal/core/requestmeta"
	"infranexus/internal/domain"
)

type snapshot struct {
	grant   domain.PassiveGrant
	program *program
}
type endpoint struct {
	current atomic.Pointer[snapshot]
	cancel  context.CancelFunc
	done    chan struct{}
}
type commit func(context.Context, domain.SatelliteUpload) error

func (s *service) Run(ctx context.Context) {
	if !s.enabled {
		return
	}
	var next time.Time
	var node domain.SatelliteIdentity
	fetch := func(ctx context.Context) ([]domain.PassiveGrant, error) {
		if node.NodeID == uuid.Nil {
			id, err := s.repo.Center(ctx)
			if err != nil {
				return nil, err
			}
			node.NodeID = id
		}
		if time.Now().After(next) {
			if err := s.repo.Cleanup(ctx); err != nil {
				s.log.WarnContext(ctx, "Receipt cleanup delayed", "event", "passive.cleanup_failed")
			}
			next = time.Now().Add(time.Hour)
		}
		return s.Grants(ctx, node)
	}
	RunNode(ctx, s.log, fetch, func(c context.Context, u domain.SatelliteUpload) error { return s.UploadPassive(c, node, u) }, s.tls)
}

// Renewals of unchanged leases keep the socket and USM clock. Changed policies
// replace the decoder only after the previous listener has stopped.
func RunNode(ctx context.Context, log *slog.Logger, fetch func(context.Context) ([]domain.PassiveGrant, error), save commit, files TLSFiles) {
	active := map[string]*endpoint{}
	stop := func(k string) { ep := active[k]; ep.cancel(); <-ep.done; delete(active, k) }
	defer func() {
		for k := range active {
			stop(k)
		}
	}()
	ticker := time.NewTicker(3 * time.Second)
	defer ticker.Stop()
	for ctx.Err() == nil {
		task := requestmeta.WithTask(ctx, uuid.NewString(), "")
		rows, err := fetch(task)
		if err != nil && ctx.Err() == nil {
			log.WarnContext(task, "Listener policy refresh deferred", "component", "collection.passive", "event", "passive.sync_failed")
		}
		wanted := map[string]domain.PassiveGrant{}
		for _, g := range rows {
			if time.Now().Before(g.Until) && g.Revision.Policy.Data().Enabled {
				if g.Revision.Protocol == "snmp" {
					wanted["snmp"] = g
				} else {
					for _, v := range g.Revision.Policy.Data().Transports {
						wanted["syslog/"+v] = g
					}
				}
			}
		}
		for k, ep := range active {
			old := ep.current.Load()
			g, ok := wanted[k]
			select {
			case <-ep.done:
				stop(k)
				continue
			default:
			}
			if !old.grant.Until.After(time.Now()) || err == nil && (!ok || g.Revision.ID != old.grant.Revision.ID || g.CredentialVersion != old.grant.CredentialVersion) {
				stop(k)
			}
		}
		for k, g := range wanted {
			if ep := active[k]; ep != nil {
				ep.current.Store(&snapshot{g, ep.current.Load().program})
				continue
			}
			prog, e := compile(g.Revision.Policy.Data())
			if e != nil {
				continue
			}
			life, cancel := context.WithCancel(ctx)
			ep := &endpoint{cancel: cancel, done: make(chan struct{})}
			ep.current.Store(&snapshot{g, prog})
			active[k] = ep
			go func() {
				defer close(ep.done)
				if err := ep.listen(life, save, log, k, files); err != nil && life.Err() == nil {
					log.ErrorContext(task, "Passive receiver stopped", "component", "collection.passive", "event", "passive.listen_failed", "protocol", k, "port", g.Revision.Policy.Data().Port)
				}
			}()
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}
func (ep *endpoint) listen(ctx context.Context, save commit, log *slog.Logger, k string, files TLSFiles) error {
	cfg := ep.current.Load().grant.Revision.Policy.Data()
	transport := strings.TrimPrefix(k, "syslog/")
	if transport == "tls" {
		cfg.Port = cfg.TLSPort
	}
	addr := ":" + strconv.Itoa(cfg.Port)
	if len(cfg.Networks) == 1 && cfg.Networks[0] == "127.0.0.1/32" {
		addr = "127.0.0.1" + addr
	}
	if transport == "tls" || transport == "tcp" {
		return ep.stream(ctx, addr, transport, files, save, log)
	}
	conn, err := net.ListenPacket("udp", addr)
	if err != nil {
		return err
	}
	defer conn.Close()
	closeOnCancel := context.AfterFunc(ctx, func() { conn.Close() })
	defer closeOnCancel()
	return ep.receive(ctx, conn.(*net.UDPConn), save, log)
}
func (ep *endpoint) receive(ctx context.Context, conn *net.UDPConn, save commit, log *slog.Logger) error {
	buf := make([]byte, 65536)
	decoder := newDecoder()
	for ctx.Err() == nil {
		n, remote, err := conn.ReadFromUDPAddrPort(buf)
		if err != nil {
			return err
		}
		now := time.Now().UTC()
		ip := remote.Addr().Unmap()
		x := ep.current.Load()
		g := x.grant
		if !allowed(g, ip, now) {
			continue
		}
		if g.Revision.Protocol == "syslog" {
			if n > 0 {
				_ = commitSample(ctx, g, ip, now, parseSyslog(buf[:n], "udp"), save, log)
			}
			continue
		}
		sample, reply, ok := decoder.decode(buf[:n], g, x.program, now)
		if ok {
			if err = commitSample(ctx, g, ip, now, sample, save, log); err != nil {
				continue
			}
		}
		if len(reply) > 0 {
			if _, err = conn.WriteToUDPAddrPort(reply, remote); err != nil && ctx.Err() == nil {
				log.WarnContext(ctx, "SNMP reply failed", "component", "collection.passive", "event", "passive.reply_failed")
			}
		}
	}
	return nil
}
func allowed(g domain.PassiveGrant, ip netip.Addr, now time.Time) bool {
	return !now.Before(g.Issued) && now.Before(g.Until) && inside(g.Revision.Policy.Data().Networks, ip)
}
func commitSample(ctx context.Context, g domain.PassiveGrant, ip netip.Addr, now time.Time, sample domain.PassiveSample, save commit, log *slog.Logger) error {
	u := domain.SatelliteUpload{TaskID: uuid.New(), Lease: g.Token, Passive: &domain.PassivePacket{Received: now, Source: ip.String(), Sample: sample}}
	task, cancel := context.WithTimeout(requestmeta.WithTask(ctx, u.TaskID.String(), ""), 10*time.Second)
	defer cancel()
	if err := save(task, u); err != nil {
		if ctx.Err() == nil {
			log.WarnContext(task, "Passive record not committed", "component", "collection.passive", "event", "passive.commit_failed")
		}
		return err
	}
	return nil
}
