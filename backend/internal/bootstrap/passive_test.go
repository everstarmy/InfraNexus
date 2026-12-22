package bootstrap

import (
	"context"
	"net"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	snmp "github.com/gosnmp/gosnmp"
	"infranexus/internal/domain"
	"infranexus/internal/repository"
	"infranexus/internal/service/passive"
)

func TestPassiveIngest(t *testing.T) {
	if os.Getenv("INFRANEXUS_REQUIRE_TIMESCALE") != "1" {
		t.Skip("dedicated TimescaleDB required")
	}
	t.Setenv("INFRANEXUS_TEST_METRIC_API", "1")
	f, d := pollFixture(t)
	app := f.container
	db := app.DB
	if err := db.Exec("CREATE TABLE mon_passive_event(blocker integer)").Error; err != nil {
		t.Fatal(err)
	}
	if MigrateMetrics(db) == nil || db.Migrator().HasTable("mon_passive_record") {
		t.Fatal("v59 rollback")
	}
	if err := db.Exec("DROP TABLE mon_passive_event").Error; err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := MigrateMetrics(db); err != nil {
			t.Fatal(err)
		}
	}
	const path = "/collection/snmp"
	catalog := receivingOK[domain.PassiveCatalog](t, f.app, "GET", path+"/catalog", f.token, nil)
	if !catalog.Enabled || catalog.Center == uuid.Nil {
		t.Fatal("catalog disabled")
	}
	cred := receivingOK[domain.CollectionCredential](t, f.app, "POST", "/collection/credentials", f.token, map[string]any{"kind": "snmp_community", "name": "receiver", "secret": "test-community"})
	sock, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	addr := sock.LocalAddr().(*net.UDPAddr)
	sock.Close()
	cfg := domain.PassivePolicy{Node: catalog.Center, Space: "lab", Port: addr.Port, Protocol: "snmp", Networks: []string{"127.0.0.1/32"}, Enabled: true, Credential: cred.ID, Rules: []domain.PassiveRule{{ID: "link", Prefix: "1.3.6.1.6.3.1.1.5", Outputs: []domain.PassiveOutput{{Key: "link", Resource: "port-1", Text: "down", Level: "warning"}}}}}
	publish := func(n int64) {
		receivingOK[bool](t, f.app, "POST", path+"/publish", f.token, domain.PassiveEdit{Version: n, Policy: cfg})
	}
	publish(0)
	svc := passive.New(repository.NewPassiveRepository(db), app.Cipher, app.Logger, true, 1)
	i := domain.SatelliteIdentity{NodeID: catalog.Center}
	ctx, stop := context.WithCancel(t.Context())
	defer stop()
	upload := func(want string) {
		g, err := svc.Grants(ctx, i)
		if err != nil || len(g) != 1 {
			t.Fatal("grant", err)
		}
		u := domain.SatelliteUpload{TaskID: uuid.New(), Lease: g[0].Token, Passive: &domain.PassivePacket{Received: time.Now().UTC(), Source: "127.0.0.1", Sample: domain.PassiveSample{Kind: "trap", Version: "v2c", OID: "1.3.6.1.6.3.1.1.5.3"}}}
		if err = svc.UploadPassive(ctx, i, u); err != nil {
			t.Fatal("upload", err)
		}
		rows := receivingOK[[]domain.PassiveRecord](t, f.app, "GET", path+"/records?id="+u.TaskID.String(), f.token, nil)
		if len(rows) != 1 || rows[0].Status != want || len(rows[0].Analysis.Data().Events) > 0 {
			t.Fatal("isolation", want)
		}
	}
	upload("unknown")
	cfg.Sources = []domain.SourceBinding{{IP: "127.0.0.1", Device: d.DeviceID}}
	publish(1)
	done := make(chan struct{})
	go func() { defer close(done); svc.Run(ctx) }()
	defer func() { stop(); <-done }()
	c, err := net.DialUDP("udp4", nil, addr)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	p := snmp.SnmpPacket{Version: snmp.Version2c, Community: "test-community", PDUType: snmp.InformRequest, RequestID: 19, Variables: []snmp.SnmpPDU{
		{Name: "1.3.6.1.2.1.1.3.0", Type: snmp.TimeTicks, Value: uint32(29)}, {Name: "1.3.6.1.6.3.1.1.4.1.0", Type: snmp.ObjectIdentifier, Value: "1.3.6.1.6.3.1.1.5.3"}}}
	send := func() {
		raw, err := p.MarshalMsg()
		if err != nil {
			t.Fatal(err)
		}
		until := time.Now().Add(6 * time.Second)
		for time.Now().Before(until) {
			c.SetDeadline(time.Now().Add(300 * time.Millisecond))
			if _, err = c.Write(raw); err == nil {
				buf := make([]byte, 4096)
				if n, e := c.Read(buf); e == nil {
					reply, e := (&snmp.GoSNMP{Version: snmp.Version2c}).UnmarshalTrap(buf[:n], false)
					if e == nil && reply.RequestID == p.RequestID && reply.PDUType == snmp.GetResponse {
						return
					}
				}
			}
			time.Sleep(80 * time.Millisecond)
		}
		t.Fatal("INFORM not acknowledged")
	}
	send()
	send()
	if f.count(t, "mon_passive_event", "device", d.DeviceID) != 1 {
		t.Fatal("duplicate events")
	}
	rows := receivingOK[[]domain.PassiveRecord](t, f.app, "GET", path+"/records?status=matched", f.token, nil)
	if len(rows) != 1 || rows[0].Duplicates < 1 || rows[0].Version != 2 || rows[0].Analysis.Data().Events[0].Text != "down" {
		t.Fatal("missing committed event")
	}
	cfg.Rules[0].Outputs[0].Text = "updated"
	a := receivingOK[domain.PassiveAnalysis](t, f.app, "POST", path+"/trial", f.token, domain.PassiveEdit{Policy: cfg, SampleID: rows[0].ID})
	if a.Events[0].Text != "updated" || f.count(t, "mon_passive_event", "device", d.DeviceID) != 1 {
		t.Fatal("trial side effect")
	}
	publish(2)
	p.RequestID++
	send()
	rows = receivingOK[[]domain.PassiveRecord](t, f.app, "GET", path+"/records?status=matched", f.token, nil)
	if len(rows) != 2 || rows[0].Analysis.Data().Events[0].Text != "updated" || rows[1].Analysis.Data().Events[0].Text != "down" {
		t.Fatal("hot publication")
	}
	// Reuse the same port number on TCP to verify protocol isolation.
	cfg.Protocol = "syslog"
	cfg.Credential = uuid.Nil
	cfg.Transports = []string{"tcp"}
	cfg.Rules = []domain.PassiveRule{{ID: "log", Prefix: "local4", When: domain.PassiveCondition{Op: "contains", OID: "message", Value: "offline"}, Outputs: []domain.PassiveOutput{{Key: "link", Resource: "port-1", Level: "warning", Text: "${message}"}}}}
	receivingOK[bool](t, f.app, "POST", "/collection/syslog/publish", f.token, domain.PassiveEdit{Policy: cfg})
	var stream net.Conn
	for range 50 {
		stream, err = net.DialTimeout("tcp4", addr.String(), time.Second)
		if err == nil {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if err != nil {
		t.Fatal(err)
	}
	if _, err = stream.Write([]byte("<164>1 - host app - - - port-offline\n<164>1 - host app - - - password=fixture-secret\n")); err != nil {
		t.Fatal(err)
	}
	stream.Close()
	var logs []domain.PassiveRecord
	for range 30 {
		logs = receivingOK[[]domain.PassiveRecord](t, f.app, "GET", "/collection/syslog/records", f.token, nil)
		if len(logs) == 2 {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if len(logs) != 2 || logs[0].Status != "unmatched" || logs[1].Status != "matched" || f.count(t, "mon_passive_event", "device", d.DeviceID) != 3 {
		t.Fatal("syslog classification or event count", len(logs))
	}
	for _, q := range []struct {
		search string
		count  int
	}{{"offline", 1}, {"fixture-secret", 0}} {
		got := receivingOK[[]domain.PassiveRecord](t, f.app, "GET", "/collection/syslog/records?search="+q.search, f.token, nil)
		if len(got) != q.count {
			t.Fatal("log search or masking", len(got))
		}
	}

	page := receivingOK[domain.IncidentPage](t, f.app, "GET", "/collection/incidents", f.token, nil)
	if len(page.Items) != 1 || page.Items[0].Occurrences != 3 {
		t.Fatalf("cross-source %+v", page.Items)
	}
	checkIncidentFlow(t, f, logs[1], page.Items[0].ID)
}
