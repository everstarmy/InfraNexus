package service

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/mail"
	"net/smtp"
	"net/textproto"
	"net/url"
	"os"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/gosnmp/gosnmp"

	"infranexus/internal/config"
	apperr "infranexus/internal/core/errors"
	"infranexus/internal/core/logger"
	"infranexus/internal/core/requestmeta"
	"infranexus/internal/domain"
)

type destination struct {
	domain.ForwardRoute
	cfg            config.ForwardConfig
	target, secret string
	tls            *tls.Config
}

type forwardService struct {
	notifications domain.NotificationService
	repo          domain.ForwardRepository
	routes        []destination
	log           *slog.Logger
}

func NewForwardService(repo domain.ForwardRepository, cfg []config.ForwardConfig, notifications domain.NotificationService, log *slog.Logger) (domain.ForwardService, error) {
	inbox := domain.ForwardRoute{ID: uuid.MustParse(domain.InboxRouteID), Kind: "inbox", Name: "站内信与 SSE", Rate: 20, Revision: "inbox"}
	s := &forwardService{repo: repo, log: log, notifications: notifications, routes: []destination{{ForwardRoute: inbox}}}
	seen := map[uuid.UUID]bool{inbox.ID: true}
	endpoints := map[[3]string]bool{}
	for _, c := range cfg {
		d, ok := parseDestination(c)
		recipient := ""
		if d.Kind == "smtp" || d.Kind == "sms" {
			recipient = c.To
		}
		key := [3]string{d.Kind, d.target, recipient}
		if !ok || seen[d.ID] || endpoints[key] {
			return nil, errors.New("invalid or duplicate collection forward destination")
		}
		seen[d.ID] = true
		endpoints[key] = true
		s.routes = append(s.routes, d)
	}
	return s, nil
}

func parseDestination(c config.ForwardConfig) (destination, bool) {
	d := destination{cfg: c, target: os.Getenv(c.TargetEnv), secret: os.Getenv(c.SecretEnv), tls: &tls.Config{MinVersion: tls.VersionTLS12}}
	d.ID, _ = uuid.Parse(c.ID)
	d.Kind = c.Kind
	d.Name = c.Name
	d.Critical = c.Critical
	d.Rate = c.Rate
	if d.Rate == 0 {
		d.Rate = 20
	}
	if d.ID == uuid.Nil || c.Name == "" || len(c.Name) > 96 || d.Rate < 1 || d.Rate > 60 || len(c.Template) > 512 || d.target == "" || c.SecretEnv != "" && d.secret == "" || strings.ContainsAny(d.target+d.secret+c.Template+c.From+c.To+c.Username, "\r\n\x00") {
		return d, false
	}
	if c.Device != "" {
		id, err := uuid.Parse(c.Device)
		if err != nil || id == uuid.Nil {
			return d, false
		}
		d.DeviceID = &id
	}
	switch c.Kind {
	case "smtp", "syslog", "trap":
		host, port, err := net.SplitHostPort(d.target)
		if err != nil || host == "" || port == "" {
			return d, false
		}
		if c.Kind == "smtp" {
			for _, a := range []string{c.From, c.To} {
				v, err := mail.ParseAddress(a)
				if err != nil || v.Address != a {
					return d, false
				}
			}
			if (c.Username == "") != (d.secret == "") {
				return d, false
			}
		}
		if c.Kind == "trap" && (d.secret == "" || !regexp.MustCompile(`^1[.]3[.]6[.]1[.]4[.]1([.][0-9]{1,9}){2,32}$`).MatchString(c.OID)) {
			return d, false
		}
	case "webhook", "wecom", "dingtalk", "feishu", "sms":
		u, err := url.Parse(d.target)
		if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.Fragment != "" || c.Kind == "sms" && (c.To == "" || d.secret == "") {
			return d, false
		}
	default:
		return d, false
	}
	b, _ := json.Marshal([]any{c, d.target, d.secret})
	d.Revision = fmt.Sprintf("%x", sha256.Sum256(b))
	return d, true
}

func (s *forwardService) List(ctx context.Context, offset int) (domain.ForwardPage, error) {
	if offset < 0 || offset > 1000000 {
		return domain.ForwardPage{}, apperr.ErrParamInvalid
	}
	routes := []domain.ForwardRoute{}
	for _, d := range s.routes {
		routes = append(routes, d.ForwardRoute)
	}
	return s.repo.Page(ctx, routes, offset)
}

func (s *forwardService) Act(ctx context.Context, actor uuid.UUID, in domain.ForwardCommand) error {
	in.Note = strings.TrimSpace(in.Note)
	if actor == uuid.Nil || len(in.Note) > 512 || strings.ContainsRune(in.Note, 0) {
		return apperr.ErrParamInvalid
	}
	switch in.Action {
	case "enable", "disable", "test":
	case "confirmed", "rejected":
		if in.Note == "" || in.Job == uuid.Nil {
			return apperr.ErrParamInvalid
		}
	default:
		return apperr.ErrParamInvalid
	}
	for _, d := range s.routes {
		if d.ID == in.Route {
			return s.repo.Change(ctx, d.ForwardRoute, actor, in)
		}
	}
	if in.Action == "confirmed" || in.Action == "rejected" {
		return s.repo.Change(ctx, domain.ForwardRoute{ID: in.Route}, actor, in)
	}
	return apperr.ErrParamInvalid
}

func (s *forwardService) Run(ctx context.Context) {
	routes := make([]domain.ForwardRoute, 0, len(s.routes))
	for _, d := range s.routes {
		routes = append(routes, d.ForwardRoute)
	}
	for {
		run := requestmeta.WithTask(ctx, uuid.NewString(), "")
		if err := s.repo.Reconcile(run, routes); err == nil {
			break
		} else if ctx.Err() == nil {
			s.log.ErrorContext(run, "Notification route reconciliation failed", append([]any{"component", "forward", "event", "forward.sync_failed"}, logger.SafeError(err)...)...)
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(10 * time.Second):
		}
	}
	var wg sync.WaitGroup
	wg.Go(func() {
		tick := time.NewTicker(time.Hour)
		defer tick.Stop()
		for {
			run := requestmeta.WithTask(ctx, uuid.NewString(), "")
			if err := s.repo.Prune(run); err != nil && ctx.Err() == nil {
				s.log.ErrorContext(run, "Notification receipt cleanup failed", append([]any{"component", "forward", "event", "forward.cleanup_failed"}, logger.SafeError(err)...)...)
			}
			select {
			case <-ctx.Done():
				return
			case <-tick.C:
			}
		}
	})
	for _, d := range s.routes {
		wg.Go(func() { s.worker(ctx, d) })
	}
	wg.Wait()
}

func (s *forwardService) worker(ctx context.Context, d destination) {
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			run := requestmeta.WithTask(ctx, uuid.NewString(), "")
			j, err := s.repo.Claim(requestmeta.WithSQLPoll(run), d.ForwardRoute)
			if err == nil && j.ID != uuid.Nil {
				run = requestmeta.WithTask(ctx, j.ID.String(), "")
				var state string
				if d.Kind == "inbox" {
					state = "delivered"
					if err := s.notifications.Send(run, []domain.Notification{{ID: j.ID, RecipientID: j.Actor, Category: "incident", EventType: "incident.test", Title: "站内通知测试", Body: "站内通道测试成功。", ActionURL: "/collection/forward"}}); err != nil {
						state = "unknown"
					}
				} else {
					state = d.send(run, j)
				}
				err = s.repo.Finish(run, j, state)
				if state == "unknown" || state == "failed" || state == "retry" && j.Attempts >= 4 {
					s.log.ErrorContext(run, "Notification requires review", "component", "forward", "event", "forward.unsuccessful", "route_id", d.ID, "result", state)
				}
			}
			if err != nil && ctx.Err() == nil {
				s.log.ErrorContext(run, "Notification transaction failed", append([]any{"component", "forward", "event", "forward.transaction_failed"}, logger.SafeError(err)...)...)
			}
		}
	}
}

func (d destination) send(parent context.Context, j domain.ForwardJob) string {
	ctx, cancel := context.WithTimeout(parent, 8*time.Second)
	defer cancel()
	tpl := d.cfg.Template
	if tpl == "" {
		tpl = "InfraNexus {event} {level} {code} {incident}"
		if j.Node != "" {
			tpl += " node={node_id}"
		}
	}
	text := strings.NewReplacer("{node_id}", j.Node, "{event}", j.Event, "{level}", j.Level, "{code}", j.Code, "{incident}", j.IncidentID.String(), "{id}", j.ID.String()).Replace(tpl)
	text = strings.Map(func(r rune) rune {
		if r < 32 {
			return ' '
		}
		return r
	}, text)
	if j.Event == "test" {
		text = "[TEST] " + text
	}
	if len(text) > 2048 {
		return "failed"
	}
	switch d.Kind {
	case "trap":
		packet := gosnmp.SnmpPacket{Version: gosnmp.Version2c, Community: d.secret, PDUType: gosnmp.SNMPv2Trap, RequestID: j.ID.ID() & 0x7fffffff, Variables: []gosnmp.SnmpPDU{
			{Name: ".1.3.6.1.2.1.1.3.0", Type: gosnmp.TimeTicks, Value: uint32(time.Since(forwardStart) / (10 * time.Millisecond))},
			{Name: ".1.3.6.1.6.3.1.1.4.1.0", Type: gosnmp.ObjectIdentifier, Value: "." + d.cfg.OID},
			{Name: "." + d.cfg.OID + ".1", Type: gosnmp.OctetString, Value: text}}}
		b, err := packet.MarshalMsg()
		if err != nil {
			return "failed"
		}
		conn, err := (&net.Dialer{}).DialContext(ctx, "udp", d.target)
		if err != nil {
			return "retry"
		}
		defer conn.Close()
		if _, err = conn.Write(b); err != nil {
			return "unknown"
		}
		return "sent"
	case "smtp", "syslog":
		conn, err := (&tls.Dialer{Config: d.tls}).DialContext(ctx, "tcp", d.target)
		if err != nil {
			return "retry"
		}
		defer conn.Close()
		deadline, _ := ctx.Deadline()
		if conn.SetDeadline(deadline) != nil {
			return "retry"
		}
		if d.Kind == "syslog" {
			msg := fmt.Sprintf("<132>1 %s - InfraNexus - incident - %s", time.Now().UTC().Format(time.RFC3339), text)
			if _, err = fmt.Fprintf(conn, "%d %s", len(msg), msg); err != nil {
				return "unknown"
			}
			return "sent"
		}
		return d.mail(conn, j, text)
	default:
		return d.post(ctx, j, text)
	}
}

var forwardStart = time.Now()

func (d destination) mail(conn net.Conn, j domain.ForwardJob, text string) string {
	host, _, _ := net.SplitHostPort(d.target)
	c, err := smtp.NewClient(conn, host)
	if err != nil {
		return "retry"
	}
	if d.cfg.Username != "" && c.Auth(smtp.PlainAuth("", d.cfg.Username, d.secret, host)) != nil {
		return "failed"
	}
	if c.Mail(d.cfg.From) != nil || c.Rcpt(d.cfg.To) != nil {
		return "retry"
	}
	w, err := c.Data()
	if err != nil {
		return "retry"
	}
	if _, err = fmt.Fprintf(w, "From: %s\r\nTo: %s\r\nSubject: InfraNexus %s\r\nMessage-ID: <%s@infranexus.local>\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n%s\r\n", d.cfg.From, d.cfg.To, j.Event, j.ID, text); err != nil {
		return "unknown"
	}
	if err = w.Close(); err != nil {
		var reply *textproto.Error
		if errors.As(err, &reply) {
			if reply.Code < 500 {
				return "retry"
			}
			return "failed"
		}
		return "unknown"
	}
	return "accepted"
}

func (d destination) post(ctx context.Context, j domain.ForwardJob, text string) string {
	payload := map[string]any{"id": j.ID, "event": j.Event, "incident": j.IncidentID, "text": text}
	switch d.Kind {
	case "wecom", "dingtalk":
		payload = map[string]any{"msgtype": "text", "text": map[string]string{"content": text}}
	case "feishu":
		payload = map[string]any{"msg_type": "text", "content": map[string]string{"text": text}}
	case "sms":
		payload["to"] = d.cfg.To
	}
	b, _ := json.Marshal(payload)
	req, err := http.NewRequestWithContext(ctx, "POST", d.target, bytes.NewReader(b))
	if err != nil {
		return "failed"
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Idempotency-Key", j.ID.String())
	if d.secret != "" {
		req.Header.Set("Authorization", "Bearer "+d.secret)
	}
	client := http.Client{Transport: &http.Transport{TLSClientConfig: d.tls, DisableKeepAlives: true}, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := client.Do(req)
	if err != nil {
		var op *net.OpError
		if errors.As(err, &op) && op.Op == "dial" {
			return "retry"
		}
		return "unknown"
	}
	defer resp.Body.Close()
	if resp.StatusCode == 429 {
		return "retry"
	}
	if resp.StatusCode >= 500 || resp.StatusCode == 408 {
		return "unknown"
	}
	if resp.StatusCode/100 != 2 {
		return "failed"
	}
	if d.Kind == "webhook" || d.Kind == "sms" {
		return "accepted"
	}
	var result struct {
		ErrCode *int `json:"errcode"`
		Code    *int `json:"code"`
		Status  *int `json:"StatusCode"`
	}
	if json.NewDecoder(io.LimitReader(resp.Body, 8192)).Decode(&result) != nil {
		return "unknown"
	}
	code := result.ErrCode
	if d.Kind == "feishu" {
		code = result.Code
		if code == nil {
			code = result.Status
		}
	}
	if code == nil {
		return "unknown"
	}
	if *code != 0 {
		return "failed"
	}
	return "accepted"
}
