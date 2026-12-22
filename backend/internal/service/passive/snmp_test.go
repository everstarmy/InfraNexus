package passive

import (
	"context"
	"errors"
	"github.com/google/uuid"
	snmp "github.com/gosnmp/gosnmp"
	"gorm.io/datatypes"
	"infranexus/internal/domain"
	"log/slog"
	"net"
	"os"
	"strings"
	"testing"
	"time"
)

const testOID = "1.3.6.1.4.1.9999.1"

func packet(t *testing.T, g domain.PassiveGrant, v snmp.SnmpVersion, kind snmp.PDUType, engine string) []byte {
	t.Helper()
	p := snmp.SnmpPacket{Version: v, Community: g.Value, RequestID: 123, MsgID: 82, MsgMaxSize: 65507, PDUType: kind, Variables: []snmp.SnmpPDU{
		{Name: uptimeOID, Type: snmp.TimeTicks, Value: uint32(90)}, {Name: trapOID, Type: snmp.ObjectIdentifier, Value: generic + ".3"},
		{Name: testOID, Type: snmp.OctetString, Value: []byte{0x80, 0x40}}, {Name: testOID, Type: snmp.OctetString, Value: []byte("password=sentinel")},
	}}
	if v == snmp.Version1 {
		p.SnmpTrap = snmp.SnmpTrap{Enterprise: "1.3.6.1.4.1.9999", AgentAddress: "192.0.2.1", GenericTrap: 6, SpecificTrap: 42, Timestamp: 10}
	}
	if v == snmp.Version3 {
		u := usm(g)
		u.AuthoritativeEngineID = engine
		u.AuthoritativeEngineBoots = 1
		p.MsgFlags = snmp.AuthPriv
		p.ContextEngineID = engine
		p.SecurityModel = snmp.UserSecurityModel
		p.SecurityParameters = u
		if kind == snmp.InformRequest {
			p.MsgFlags |= snmp.Reportable
		}
		if err := u.InitSecurityKeys(); err != nil {
			t.Fatal(err)
		}
		if err := u.InitPacket(&p); err != nil {
			t.Fatal(err)
		}
	}
	b, err := p.MarshalMsg()
	if err != nil {
		t.Fatal(err)
	}
	return b
}
func policy() domain.PassivePolicy {
	return domain.PassivePolicy{Protocol: "snmp", Modules: []domain.MIBModule{{Name: "TEST", Imports: []string{"IF-MIB"}, Entries: []domain.MIBEntry{{Name: "flags", OID: testOID, Public: true, Bits: map[string]string{"0": "fault", "9": "high"}}}}}, Rules: []domain.PassiveRule{{ID: "link", Prefix: generic, When: domain.PassiveCondition{Op: "bit", OID: testOID, Value: "9"}, Outputs: []domain.PassiveOutput{{Key: "port", Level: "critical", Text: "${" + testOID + "}"}}}}}
}
func TestNotifications(t *testing.T) {
	prog, err := compile(policy())
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		version snmp.SnmpVersion
		kind    snmp.PDUType
	}{{snmp.Version1, snmp.Trap}, {snmp.Version2c, snmp.SNMPv2Trap}, {snmp.Version2c, snmp.InformRequest}, {snmp.Version3, snmp.SNMPv2Trap}, {snmp.Version3, snmp.InformRequest}} {
		t.Run(tc.version.String()+tc.kind.String(), func(t *testing.T) {
			d := newDecoder()
			g := domain.PassiveGrant{Kind: "snmp_community", Value: "test-only"}
			if tc.version == snmp.Version3 {
				g = domain.PassiveGrant{Kind: "snmp_usm", Username: "fixture", Value: "test-auth-only\ntest-priv-only"}
			}
			raw := packet(t, g, tc.version, tc.kind, d.engine)
			s, b, ok := d.decode(raw, g, prog, time.Now())
			if !ok {
				t.Fatal("valid notification rejected")
			}
			if tc.kind == snmp.InformRequest {
				c := snmp.GoSNMP{Version: tc.version}
				if tc.version == snmp.Version3 {
					c.SecurityModel = snmp.UserSecurityModel
					c.SecurityParameters = usm(g)
					c.MsgFlags = snmp.AuthPriv
				}
				reply, err := c.UnmarshalTrap(b, true)
				if err != nil || reply.RequestID != 123 || reply.PDUType != snmp.GetResponse {
					t.Fatal("invalid ack", err)
				}
			} else if len(b) > 0 {
				t.Fatal("trap got ack")
			}
			if tc.version == snmp.Version1 {
				if s.OID != "1.3.6.1.4.1.9999.0.42" {
					t.Fatal("enterprise")
				}
			} else {
				id := uuid.New()
				a := prog.analyze(s, &id, "")
				if len(a.Events) != 1 || a.Events[0].Text != "fault, high" || len(a.Variables) != 4 || a.Variables[3].Hex != "" || strings.Contains(a.Variables[3].Value, "sentinel") {
					t.Fatal("wrong bit translation or masking")
				}
			}
			g.Value = "different-auth\nwrong-privacy"
			if _, _, ok = d.decode(raw, g, prog, time.Now()); ok {
				t.Fatal("accepted wrong secret")
			}
		})
	}
}
func TestInvalidModules(t *testing.T) {
	for _, dep := range []string{"missing", "TEST"} {
		p := policy()
		p.Modules[0].Imports = []string{dep}
		if _, err := compile(p); err == nil {
			t.Fatal("accepted invalid dependency")
		}
	}
	p := policy()
	p.Modules[0].Entries[0].OID = uptimeOID
	if _, err := compile(p); err == nil {
		t.Fatal("builtin collision")
	}
}

func TestDiscoveryAndIsolation(t *testing.T) {
	d := newDecoder()
	c := domain.PassiveGrant{Kind: "snmp_usm", Username: "fixture", Value: "fixture-auth\nfixture-priv"}
	p := snmp.SnmpPacket{Version: snmp.Version3, SecurityModel: snmp.UserSecurityModel, SecurityParameters: &snmp.UsmSecurityParameters{}, PDUType: snmp.GetRequest, MsgFlags: snmp.Reportable, MsgMaxSize: 65507, MsgID: 23}
	raw, err := p.MarshalMsg()
	if err != nil {
		t.Fatal(err)
	}
	prog, _ := compile(policy())
	_, reply, ok := d.decode(raw, c, prog, time.Now())
	if ok || len(reply) == 0 {
		t.Fatal("discovery failed")
	}
	client := snmp.GoSNMP{Version: snmp.Version3, SecurityParameters: &snmp.UsmSecurityParameters{}, SecurityModel: snmp.UserSecurityModel}
	report, err := client.UnmarshalTrap(reply, true)
	if err != nil || report.PDUType != snmp.Report || report.SecurityParameters.(*snmp.UsmSecurityParameters).AuthoritativeEngineID != d.engine {
		t.Fatal("bad report", err)
	}
	cfg := policy()
	now := time.Now()
	a, b := uuid.New(), uuid.New()
	cfg.Sources = []domain.SourceBinding{{IP: "192.0.2.2", Device: a}, {IP: "192.0.2.2", Device: b}}
	m := domain.PassivePacket{Source: "192.0.2.2", Received: now}
	if id, status := resolve(cfg, m); id != nil || status != "ambiguous" {
		t.Fatal("shared source")
	}
	cfg.Sources[1].Until = &now
	if id, _ := resolve(cfg, m); id == nil || *id != a {
		t.Fatal("validity boundary")
	}
}

func TestRejectInformWhenSaveFails(t *testing.T) {
	g := domain.PassiveGrant{Kind: "snmp_community", Value: "isolated", Until: time.Now().Add(time.Minute), Revision: domain.PassiveRevision{Protocol: "snmp", Policy: datatypes.NewJSONType(domain.PassivePolicy{Networks: []string{"127.0.0.1/32"}})}}
	prog, _ := compile(policy())
	ep := &endpoint{}
	ep.current.Store(&snapshot{grant: g, program: prog})
	socket, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	defer socket.Close()
	done := make(chan struct{})
	called := make(chan struct{}, 1)
	ctx, cancel := context.WithCancel(t.Context())
	go func() {
		defer close(done)
		_ = ep.receive(ctx, socket, func(context.Context, domain.SatelliteUpload) error {
			called <- struct{}{}
			return errors.New("fixture")
		}, slog.Default())
	}()
	defer func() { cancel(); socket.Close(); <-done }()
	c, err := net.DialUDP("udp4", nil, socket.LocalAddr().(*net.UDPAddr))
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	if _, err = c.Write(packet(t, g, snmp.Version2c, snmp.InformRequest, "")); err != nil {
		t.Fatal(err)
	}
	select {
	case <-called:
	case <-time.After(time.Second):
		t.Fatal("not received")
	}
	c.SetReadDeadline(time.Now().Add(150 * time.Millisecond))
	if _, err = c.Read(make([]byte, 2048)); !errors.Is(err, os.ErrDeadlineExceeded) {
		t.Fatal("confirmed before durable save", err)
	}
}

func TestRulesOrderAndLimits(t *testing.T) {
	p := policy()
	r := p.Rules[0]
	r.When = domain.PassiveCondition{Op: "all", Children: []domain.PassiveCondition{{Op: "exists", OID: testOID}, {Op: "not", Children: []domain.PassiveCondition{{Op: "eq", OID: testOID, Value: "skip"}}}}}
	r.Exact = generic + ".4"
	r.Prefix = ""
	r.Continue = true
	p.Rules = nil
	for _, id := range []string{"b", "a"} {
		r.ID = id
		r.Outputs = []domain.PassiveOutput{{Key: id, Text: "first", Level: "info", Recovery: true}, {Key: id + "2", Text: "second", Level: "info"}}
		p.Rules = append(p.Rules, r)
	}
	g, err := compile(p)
	if err != nil {
		t.Fatal(err)
	}
	device := uuid.New()
	s := domain.PassiveSample{OID: generic + ".4", Variables: []domain.PassiveVariable{{OID: testOID, Value: "yes"}}}
	a := g.analyze(s, &device, "")
	if len(a.Events) != 4 || a.Events[0].Key != "a" || !a.Events[0].Recovery {
		t.Fatal("ordering or continuation")
	}
	s.OID += ".1"
	if len(g.analyze(s, &device, "").Events) != 0 {
		t.Fatal("exact rule matched child OID")
	}
	p.Rules[0].When = domain.PassiveCondition{Op: "regex", OID: testOID, Value: "["}
	if _, err = compile(p); err == nil {
		t.Fatal("bad regex accepted")
	}
}

func TestIncidentIdentityUsesUnambiguousRawValue(t *testing.T) {
	id := uuid.New()
	p := policy()
	r := &p.Rules[0]
	r.When = domain.PassiveCondition{}
	r.Outputs[0].Resource = "port-${" + testOID + "}"
	g, err := compile(p)
	if err != nil {
		t.Fatal(err)
	}
	sample := domain.PassiveSample{OID: generic + ".3", Variables: []domain.PassiveVariable{{OID: testOID, Hex: "8040", Value: "42"}}}
	a := g.analyze(sample, &id, "")
	if len(a.Events) != 1 || a.Events[0].Resource != "port-42" || a.Events[0].Text == "42" {
		t.Fatal(a)
	}
	sample.Variables = append(sample.Variables, domain.PassiveVariable{OID: testOID, Value: "43"})
	if got := g.analyze(sample, &id, ""); len(got.Events) != 1 || got.Events[0].Resource != "" {
		t.Fatal("ambiguous component", got)
	}
	if got := g.analyze(sample, nil, "ambiguous"); len(got.Events) > 0 {
		t.Fatal("shared source promoted")
	}
}
