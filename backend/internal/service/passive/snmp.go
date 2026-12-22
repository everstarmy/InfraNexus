package passive

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"fmt"
	"net/netip"
	"slices"
	"strconv"
	"strings"
	"time"

	snmp "github.com/gosnmp/gosnmp"
	"infranexus/internal/domain"
)

type clock struct {
	boots, seconds uint32
	at             time.Time
}
type decoder struct {
	engine string
	start  time.Time
	clocks map[string]clock
}

func newDecoder() *decoder {
	// A fresh authoritative identity on each bind forces INFORM discovery after restart.
	b := make([]byte, 16)
	rand.Read(b)
	return &decoder{engine: "\x80\x00\x00\x00\x05" + string(b), start: time.Now(), clocks: map[string]clock{}}
}
func usm(g domain.PassiveGrant) *snmp.UsmSecurityParameters {
	a, b, _ := strings.Cut(g.Value, "\n")
	return &snmp.UsmSecurityParameters{UserName: g.Username, AuthenticationProtocol: snmp.SHA256, AuthenticationPassphrase: a, PrivacyProtocol: snmp.AES, PrivacyPassphrase: b}
}
func (d *decoder) checkV3(p *snmp.SnmpPacket, g domain.PassiveGrant, now time.Time) bool {
	u, ok := p.SecurityParameters.(*snmp.UsmSecurityParameters)
	if !ok || p.SecurityModel != snmp.UserSecurityModel || p.MsgFlags&3 != snmp.AuthPriv || u.UserName != g.Username || len(u.AuthoritativeEngineID) < 5 || len(u.AuthoritativeEngineID) > 32 || u.AuthoritativeEngineBoots >= 2147483647 {
		return false
	}
	if p.PDUType == snmp.InformRequest {
		diff := int64(u.AuthoritativeEngineTime) - int64(now.Sub(d.start)/time.Second)
		return u.AuthoritativeEngineID == d.engine && u.AuthoritativeEngineBoots == 1 && diff >= -150 && diff <= 150
	}
	id := u.AuthoritativeEngineID
	last, seen := d.clocks[id]
	if !seen && len(d.clocks) >= 4096 {
		return false
	}
	if seen && (u.AuthoritativeEngineBoots < last.boots || u.AuthoritativeEngineBoots == last.boots && int64(u.AuthoritativeEngineTime)+150 < int64(last.seconds)+int64(now.Sub(last.at)/time.Second)) {
		return false
	}
	if !seen || u.AuthoritativeEngineBoots > last.boots || u.AuthoritativeEngineTime > last.seconds {
		d.clocks[id] = clock{u.AuthoritativeEngineBoots, u.AuthoritativeEngineTime, now}
	}
	return true
}
func (d *decoder) discovery(raw []byte, now time.Time) []byte {
	client := snmp.GoSNMP{Version: snmp.Version3, SecurityModel: snmp.UserSecurityModel, SecurityParameters: &snmp.UsmSecurityParameters{}}
	p, err := client.UnmarshalTrap(raw, true)
	if err != nil || p.Version != snmp.Version3 || p.MsgFlags != snmp.Reportable || p.PDUType != snmp.GetRequest || len(p.Variables) != 0 {
		return nil
	}
	u := p.SecurityParameters.(*snmp.UsmSecurityParameters)
	if u.UserName != "" || u.AuthoritativeEngineID != "" {
		return nil
	}
	u.AuthoritativeEngineID = d.engine
	u.AuthoritativeEngineBoots = 1
	u.AuthoritativeEngineTime = uint32(now.Sub(d.start) / time.Second)
	p.MsgFlags = snmp.NoAuthNoPriv
	p.PDUType = snmp.Report
	p.ContextEngineID = d.engine
	p.Variables = []snmp.SnmpPDU{{Name: "1.3.6.1.6.3.15.1.1.4.0", Type: snmp.Counter32, Value: uint32(1)}}
	b, _ := p.MarshalMsg()
	return b
}

// This boundary never sends a packet. Its caller must commit or fsync first.
func (d *decoder) decode(raw []byte, g domain.PassiveGrant, prog *program, now time.Time) (sample domain.PassiveSample, response []byte, ok bool) {
	defer func() {
		if recover() != nil {
			sample = domain.PassiveSample{}
			response = nil
			ok = false
		}
	}()
	if len(raw) < 12 || len(raw) > 65507 || g.Value == "" {
		return
	}
	client := snmp.GoSNMP{Version: snmp.Version2c}
	v3 := g.Kind == "snmp_usm"
	if v3 {
		client.Version = snmp.Version3
		client.SecurityModel = snmp.UserSecurityModel
		client.MsgFlags = snmp.AuthPriv
		client.SecurityParameters = usm(g)
	} else if g.Kind != "snmp_community" {
		return
	}
	p, err := client.UnmarshalTrap(append([]byte(nil), raw...), true)
	if v3 && (err != nil || p.MsgFlags == snmp.Reportable) {
		return sample, d.discovery(raw, now), false
	}
	if err != nil || len(p.Variables) > 128 || p.Error != snmp.NoError {
		return
	}
	if v3 {
		if p.Version != snmp.Version3 || !d.checkV3(p, g, now) {
			return
		}
		sample.Version = "v3"
		if p.PDUType == snmp.SNMPv2Trap {
			sample.Engine = hex.EncodeToString([]byte(p.SecurityParameters.(*snmp.UsmSecurityParameters).AuthoritativeEngineID))
		}
	} else {
		if p.Version != snmp.Version1 && p.Version != snmp.Version2c || subtle.ConstantTimeCompare([]byte(g.Value), []byte(p.Community)) != 1 {
			return
		}
		sample.Version = "v2c"
	}
	sample.Kind = "trap"
	sample.Request = p.RequestID
	if p.Version == snmp.Version1 {
		if p.PDUType != snmp.Trap || p.GenericTrap < 0 || p.GenericTrap > 6 || p.SpecificTrap < 0 {
			return
		}
		sample.Version = "v1"
		sample.Enterprise = strings.TrimPrefix(p.Enterprise, ".")
		sample.Uptime = uint32(p.Timestamp)
		if !oid(sample.Enterprise) {
			return
		}
		sample.OID = generic + "." + strconv.Itoa(p.GenericTrap+1)
		if p.GenericTrap == 6 {
			sample.OID = sample.Enterprise + ".0." + strconv.Itoa(p.SpecificTrap)
		}
	} else {
		if p.PDUType != snmp.SNMPv2Trap && p.PDUType != snmp.InformRequest || len(p.Variables) < 2 {
			return
		}
		a, b := p.Variables[0], p.Variables[1]
		if strings.TrimPrefix(a.Name, ".") != uptimeOID || a.Type != snmp.TimeTicks || strings.TrimPrefix(b.Name, ".") != trapOID || b.Type != snmp.ObjectIdentifier {
			return
		}
		sample.Uptime = uint32(snmp.ToBigInt(a.Value).Uint64())
		sample.OID = strings.TrimPrefix(fmt.Sprint(b.Value), ".")
	}
	if !oid(sample.OID) {
		return
	}
	for _, v := range p.Variables {
		x := domain.PassiveVariable{OID: strings.TrimPrefix(v.Name, "."), Type: v.Type.String()}
		if !oid(x.OID) {
			return
		}
		switch value := v.Value.(type) {
		case []byte:
			e := prog.entry(x.OID)
			if !e.Public || sensitive.Match(value) || len(value) > 1024 || slices.ContainsFunc(strings.Split(g.Value, "\n"), func(secret string) bool { return secret != "" && strings.Contains(string(value), secret) }) {
				x.Value = "[已脱敏]"
			} else {
				x.Hex = hex.EncodeToString(value)
				x.Value = bounded(strings.ToValidUTF8(strings.ReplaceAll(string(value), "\x00", "�"), "�"))
			}
		case string:
			if v.Type == snmp.ObjectIdentifier {
				x.Value = strings.TrimPrefix(value, ".")
				if !oid(x.Value) {
					return
				}
			} else if v.Type == snmp.IPAddress {
				if _, err := netip.ParseAddr(value); err != nil {
					return
				}
				x.Value = value
			} else {
				x.Value = "[已脱敏]"
			}
		default:
			x.Value = bounded(fmt.Sprint(value))
		}
		sample.Variables = append(sample.Variables, x)
	}
	if p.PDUType == snmp.InformRequest {
		sample.Kind = "inform"
		p.PDUType = snmp.GetResponse
		p.ErrorIndex = 0
		if v3 {
			p.MsgFlags = snmp.AuthPriv
			u := p.SecurityParameters.(*snmp.UsmSecurityParameters)
			u.AuthoritativeEngineTime = uint32(now.Sub(d.start) / time.Second)
			u.PrivacyParameters = make([]byte, 8)
			rand.Read(u.PrivacyParameters)
		}
		response, err = p.MarshalMsg()
		if err != nil || len(response) > 65507 || v3 && uint32(len(response)) > p.MsgMaxSize {
			return sample, nil, false
		}
	}
	return sample, response, true
}
