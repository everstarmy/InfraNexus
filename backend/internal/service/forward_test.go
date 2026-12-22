package service

import (
	"bufio"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/gosnmp/gosnmp"

	"infranexus/internal/config"
	"infranexus/internal/domain"
)

func TestForwardProtocols(t *testing.T) {
	job := domain.ForwardJob{ID: uuid.New(), Event: "opened", Level: "critical", Code: "link"}
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var payload map[string]any
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil || r.Header.Get("Idempotency-Key") != job.ID.String() {
			t.Error("invalid request")
		}
		switch r.URL.Path {
		case "/retry":
			w.WriteHeader(429)
		case "/uncertain":
			w.WriteHeader(503)
		case "/redirect":
			http.Redirect(w, r, "/sms", 302)
		case "/sms":
			if payload["to"] != "fixture" || r.Header.Get("Authorization") != "Bearer sentinel" {
				t.Error("sms")
			}
		case "/dingtalk", "/wecom":
			if payload["msgtype"] != "text" {
				t.Error("robot")
			}
			fmt.Fprint(w, `{"errcode":0}`)
		case "/feishu":
			if payload["msg_type"] != "text" {
				t.Error("robot")
			}
			fmt.Fprint(w, `{"code":0}`)
		}
	}))
	defer server.Close()
	pool := x509.NewCertPool()
	pool.AddCert(server.Certificate())
	makeDest := func(kind, target string) destination {
		t.Helper()
		t.Setenv("TEST_NOTIFY_TARGET", target)
		t.Setenv("TEST_NOTIFY_KEY", "sentinel")
		c := config.ForwardConfig{ID: uuid.NewString(), Name: "fixture", Kind: kind, To: "fixture", TargetEnv: "TEST_NOTIFY_TARGET", SecretEnv: "TEST_NOTIFY_KEY", OID: "1.3.6.1.4.1.32473.1"}
		if kind == "smtp" {
			c.From = "from@example.test"
			c.To = "to@example.test"
			c.SecretEnv = ""
		}
		d, ok := parseDestination(c)
		if !ok {
			t.Fatal(kind)
		}
		d.tls.RootCAs = pool
		b, _ := json.Marshal(d.ForwardRoute)
		if strings.Contains(string(b), "sentinel") || strings.Contains(string(b), target) {
			t.Fatal("destination leaked")
		}
		return d
	}
	for _, kind := range []string{"webhook", "sms", "dingtalk", "wecom", "feishu"} {
		if got := makeDest(kind, server.URL+"/"+kind).send(t.Context(), job); got != "accepted" {
			t.Fatal(kind, got)
		}
	}
	for path, want := range map[string]string{"retry": "retry", "uncertain": "unknown", "redirect": "failed"} {
		if got := makeDest("webhook", server.URL+"/"+path).send(t.Context(), job); got != want {
			t.Fatal(path, got)
		}
	}
	udp, err := net.ListenPacket("udp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer udp.Close()
	if got := makeDest("trap", udp.LocalAddr().String()).send(t.Context(), job); got != "sent" {
		t.Fatal(got)
	}
	buf := make([]byte, 4096)
	udp.SetReadDeadline(time.Now().Add(time.Second))
	n, _, err := udp.ReadFrom(buf)
	if err != nil {
		t.Fatal(err)
	}
	sn := &gosnmp.GoSNMP{}
	packet, err := sn.SnmpDecodePacket(buf[:n])
	if err != nil || packet.PDUType != gosnmp.SNMPv2Trap || len(packet.Variables) != 3 {
		t.Fatal(err)
	}
	for _, kind := range []string{"smtp", "syslog"} {
		l, err := tls.Listen("tcp", "127.0.0.1:0", &tls.Config{Certificates: server.TLS.Certificates})
		if err != nil {
			t.Fatal(err)
		}
		got := make(chan string, 1)
		go func() {
			conn, err := l.Accept()
			if err != nil {
				got <- ""
				return
			}
			defer conn.Close()
			conn.SetDeadline(time.Now().Add(time.Second * 3))
			if kind == "syslog" {
				b := make([]byte, 2048)
				n, _ := conn.Read(b)
				got <- string(b[:n])
				return
			}
			fmt.Fprint(conn, "220 fixture\r\n")
			scanner := bufio.NewScanner(conn)
			data := false
			body := ""
			for scanner.Scan() {
				line := scanner.Text()
				if data {
					if line == "." {
						fmt.Fprint(conn, "250 accepted\r\n")
						break
					}
					body += line
					continue
				}
				if line == "DATA" {
					data = true
					fmt.Fprint(conn, "354 send\r\n")
				} else {
					fmt.Fprint(conn, "250 fixture\r\n")
				}
			}
			got <- body
		}()
		state := makeDest(kind, l.Addr().String()).send(t.Context(), job)
		l.Close()
		if body := <-got; !strings.Contains(body, "opened critical link") || kind == "smtp" && state != "accepted" || kind == "syslog" && state != "sent" {
			t.Fatal(kind, state)
		}
	}
}
