package passive

import (
	"bufio"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/pem"
	"fmt"
	"log/slog"
	"net"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"gorm.io/datatypes"
	"infranexus/internal/domain"
)

func TestSyslogParsing(t *testing.T) {
	for _, tc := range []struct{ raw, format, timestamp, msg string }{
		{"<164>1 2026-12-18T08:00:00+08:00 router test 1 A [event x=\"a\\]b\"][other] 端口断开", "5424", "2026-12-18T00:00:00Z", "端口断开"},
		{"<13>Dec  8 01:02:03 host app[34]: offline", "3164", "", "offline"},
		{"vendor private format", "vendor", "", "vendor private format"},
		{"<165>1 - - - - - - token=sentinel", "5424", "", "[已脱敏]"},
	} {
		s := parseSyslog([]byte(tc.raw), "udp")
		got := map[string]string{}
		for _, v := range s.Variables {
			got[v.OID] = v.Value
		}
		if got["format"] != tc.format || got["timestamp"] != tc.timestamp || got["message"] != tc.msg {
			t.Error("incorrect syslog decoding", tc.format)
		}
	}
	for _, raw := range []string{"999999 bad", "65536 bad", "23 truncated", "0 bad", "no terminator"} {
		if _, err := readFrame(bufio.NewReader(strings.NewReader(raw))); err == nil {
			t.Fatal("invalid frame accepted")
		}
	}
}
func TestSyslogStreams(t *testing.T) {
	srv := httptest.NewTLSServer(nil)
	defer srv.Close()
	pair := srv.TLS.Certificates[0]
	key, err := x509.MarshalPKCS8PrivateKey(pair.PrivateKey)
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	files := TLSFiles{dir + "/cert", dir + "/key"}
	for file, block := range map[string]*pem.Block{files.Cert: {Type: "CERTIFICATE", Bytes: pair.Certificate[0]}, files.Key: {Type: "PRIVATE KEY", Bytes: key}} {
		if err = os.WriteFile(file, pem.EncodeToMemory(block), 0600); err != nil {
			t.Fatal(err)
		}
	}
	roots := x509.NewCertPool()
	roots.AddCert(srv.Certificate())
	for _, mode := range []string{"udp", "tcp", "tls"} {
		t.Run(mode, func(t *testing.T) {
			l, err := net.Listen("tcp", "127.0.0.1:0")
			if err != nil {
				t.Fatal(err)
			}
			port := l.Addr().(*net.TCPAddr).Port
			addr := l.Addr().String()
			l.Close()
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			cfg := domain.PassivePolicy{Protocol: "syslog", Port: port, TLSPort: port, Networks: []string{"127.0.0.1/32"}}
			ep := &endpoint{}
			g := domain.PassiveGrant{Revision: domain.PassiveRevision{Protocol: "syslog", Policy: datatypes.NewJSONType(cfg)}, Until: time.Now().Add(time.Minute)}
			ep.current.Store(&snapshot{grant: g})
			received := make(chan domain.PassiveSample, 5)
			done := make(chan error, 1)
			go func() {
				done <- ep.listen(ctx, func(_ context.Context, u domain.SatelliteUpload) error { received <- u.Passive.Sample; return nil }, slog.Default(), "syslog/"+mode, files)
			}()
			var c net.Conn
			for range 50 {
				time.Sleep(20 * time.Millisecond)
				if mode == "tls" {
					c, err = tls.Dial("tcp", addr, &tls.Config{RootCAs: roots, MinVersion: tls.VersionTLS12})
				} else {
					c, err = net.Dial(mode, addr)
				}
				if err == nil {
					break
				}
			}
			if err != nil {
				t.Fatal(err)
			}
			defer c.Close()
			msg := "<164>1 - example app - - - FAULT 端口"
			if mode == "udp" {
				_, err = c.Write([]byte(msg))
			} else {
				_, err = fmt.Fprintf(c, "%d %s", len(msg), msg[:5])
				if err != nil {
					t.Fatal(err)
				}
				_, err = fmt.Fprintf(c, "%s%s\r\n", msg[5:], msg)
			}
			if err != nil {
				t.Fatal(err)
			}
			cfg.Rules = []domain.PassiveRule{{ID: "fault", Prefix: "local4", When: domain.PassiveCondition{OID: "message", Op: "regex", Value: "^FAULT"}, Outputs: []domain.PassiveOutput{{Key: "fault", Text: "${message}", Level: "warning"}}}}
			prog, err := compile(cfg)
			if err != nil {
				t.Fatal(err)
			}
			id := uuid.New()
			count := 2
			if mode == "udp" {
				count = 1
			}
			for range count {
				select {
				case s := <-received:
					a := prog.analyze(s, &id, "")
					if len(a.Events) != 1 || a.Events[0].Text != "FAULT 端口" || s.Variables[0].Value != mode {
						t.Fatal("wrong classification")
					}
				case err := <-done:
					t.Fatal("listener stopped", err)
				case <-time.After(2 * time.Second):
					t.Fatal("listener timeout")
				}
			}
			cancel()
			select {
			case <-done:
			case <-time.After(time.Second):
				t.Fatal("shutdown blocked")
			}
		})
	}
}
