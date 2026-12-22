package passive

import (
	"bufio"
	"bytes"
	"context"
	"crypto/tls"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/netip"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"infranexus/internal/domain"
)

type TLSFiles struct{ Cert, Key string }

const maxFrame = 65535

var badFrame = errors.New("invalid syslog frame")
var legacy = regexp.MustCompile(`^([A-Z][a-z]{2} [ 0-9][0-9] [0-9]{2}:[0-9]{2}:[0-9]{2}) ([^ ]+) (.*)$`)
var tag = regexp.MustCompile(`^([^ :\[]+)(?:\[([0-9]+)\])?: ?(.*)$`)
var facilities = []string{"kern", "user", "mail", "daemon", "auth", "syslog", "lpr", "news", "uucp", "clock", "authpriv", "ftp", "ntp", "audit", "alert", "clock2", "local0", "local1", "local2", "local3", "local4", "local5", "local6", "local7"}
var severities = []string{"emerg", "alert", "crit", "err", "warning", "notice", "info", "debug"}

// An octet count is bytes, never runes. Limit the prefix before allocating.
func readFrame(r *bufio.Reader) ([]byte, error) {
	for i := 1; i <= 6; i++ {
		head, err := r.Peek(i)
		if err != nil {
			return nil, err
		}
		ch := head[i-1]
		if ch == ' ' && i > 1 {
			n, err := strconv.Atoi(string(head[:i-1]))
			if err != nil || n < 1 || n > maxFrame || head[0] == '0' {
				return nil, badFrame
			}
			if _, err = r.Discard(i); err != nil {
				return nil, err
			}
			b := make([]byte, n)
			_, err = io.ReadFull(r, b)
			return b, err
		}
		if ch < '0' || ch > '9' {
			break
		}
		if i == 6 {
			return nil, badFrame
		}
	}
	line, err := r.ReadSlice('\n')
	if err != nil {
		return nil, err
	}
	return bytes.TrimSuffix(line[:len(line)-1], []byte{'\r'}), nil
}
func structured(s string) (string, string, bool) {
	if s == "-" {
		return "", "", true
	}
	if strings.HasPrefix(s, "- ") {
		return "", s[2:], true
	}
	if !strings.HasPrefix(s, "[") {
		return "", "", false
	}
	escaped, quoted := false, false
	for i, c := range s {
		if escaped {
			escaped = false
			continue
		}
		if c == '\\' && quoted {
			escaped = true
			continue
		}
		if c == '"' {
			quoted = !quoted
			continue
		}
		if c == ']' && !quoted {
			if i+1 == len(s) {
				return s, "", true
			}
			if s[i+1] == ' ' {
				return s[:i+1], s[i+2:], true
			}
			if s[i+1] != '[' {
				return "", "", false
			}
		}
	}
	return "", "", false
}
func parseSyslog(b []byte, transport string) domain.PassiveSample {
	s := domain.PassiveSample{Kind: "log", Version: "syslog", OID: "vendor"}
	add := func(k, v string) {
		if v == "" || v == "-" {
			return
		}
		if sensitive.MatchString(v) {
			v = "[已脱敏]"
		}
		s.Variables = append(s.Variables, domain.PassiveVariable{OID: k, Value: bounded(v), Type: "text"})
	}
	add("transport", transport)
	if !utf8.Valid(b) {
		add("encoding", "unknown")
	}
	raw := strings.ToValidUTF8(strings.ReplaceAll(string(b), "\x00", "�"), "�")
	raw = strings.TrimRight(raw, "\r\n")
	if end := strings.IndexByte(raw, '>'); end >= 2 && end <= 4 && raw[0] == '<' {
		if pri, err := strconv.ParseUint(raw[1:end], 10, 8); err == nil && pri <= 191 {
			f, l := facilities[pri/8], severities[pri%8]
			s.OID = f + "." + l
			add("facility", f)
			add("severity", l)
			raw = raw[end+1:]
		}
	}
	// Preserve the sender's time separately. A year or zone is never inferred.
	fields := strings.SplitN(raw, " ", 7)
	if len(fields) == 7 && fields[0] == "1" {
		sd, msg, ok := structured(fields[6])
		if ok {
			add("format", "5424")
			if t, err := time.Parse(time.RFC3339Nano, fields[1]); err == nil {
				add("timestamp", t.UTC().Format(time.RFC3339Nano))
			} else {
				add("time_status", "unknown")
				add("reported", fields[1])
			}
			add("hostname", fields[2])
			add("app", fields[3])
			add("pid", fields[4])
			add("msgid", fields[5])
			add("structured", sd)
			add("message", strings.TrimPrefix(msg, "\ufeff"))
			return s
		}
	}
	if m := legacy.FindStringSubmatch(raw); m != nil {
		add("format", "3164")
		add("time_status", "year_zone_unknown")
		add("reported", m[1])
		add("hostname", m[2])
		raw = m[3]
		if v := tag.FindStringSubmatch(raw); v != nil {
			add("app", v[1])
			add("pid", v[2])
			raw = v[3]
		}
	} else {
		add("format", "vendor")
		add("time_status", "unknown")
	}
	add("message", raw)
	return s
}
func (ep *endpoint) stream(ctx context.Context, addr, transport string, files TLSFiles, save commit, log *slog.Logger) error {
	var cfg *tls.Config
	if transport == "tls" {
		pair, err := tls.LoadX509KeyPair(files.Cert, files.Key)
		if err != nil {
			return err
		}
		cfg = &tls.Config{Certificates: []tls.Certificate{pair}, MinVersion: tls.VersionTLS12}
	}
	l, err := net.Listen("tcp", addr)
	if err != nil {
		return err
	}
	life, cancel := context.WithCancel(ctx)
	var wg sync.WaitGroup
	defer wg.Wait()
	defer cancel()
	defer l.Close()
	stop := context.AfterFunc(life, func() { l.Close() })
	defer stop()
	slots := make(chan struct{}, 64)
	for {
		c, err := l.Accept()
		if err != nil {
			return err
		}
		ip := c.RemoteAddr().(*net.TCPAddr).AddrPort().Addr().Unmap()
		if !allowed(ep.current.Load().grant, ip, time.Now()) {
			c.Close()
			continue
		}
		select {
		case slots <- struct{}{}:
		default:
			c.Close()
			continue
		}
		wg.Go(func() {
			defer func() { <-slots }()
			defer c.Close()
			done := context.AfterFunc(life, func() { c.Close() })
			defer done()
			var stream net.Conn = c
			if cfg != nil {
				secure := tls.Server(c, cfg)
				c.SetDeadline(time.Now().Add(10 * time.Second))
				if err := secure.HandshakeContext(life); err != nil {
					return
				}
				stream = secure
			}
			ep.readStream(life, stream, ip, transport, save, log)
		})
	}
}
func (ep *endpoint) readStream(ctx context.Context, c net.Conn, ip netip.Addr, transport string, save commit, log *slog.Logger) {
	r := bufio.NewReaderSize(c, maxFrame+1)
	for ctx.Err() == nil {
		c.SetReadDeadline(time.Now().Add(60 * time.Second))
		b, err := readFrame(r)
		if err != nil {
			return
		}
		now := time.Now().UTC()
		g := ep.current.Load().grant
		if !allowed(g, ip, now) {
			return
		}
		if len(b) > 0 && commitSample(ctx, g, ip, now, parseSyslog(b, transport), save, log) != nil {
			return
		}
	}
}
