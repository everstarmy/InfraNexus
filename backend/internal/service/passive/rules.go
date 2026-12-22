package passive

import (
	"cmp"
	"encoding/hex"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	apperr "infranexus/internal/core/errors"
	"infranexus/internal/domain"
)

const trapOID = "1.3.6.1.6.3.1.1.4.1.0"
const uptimeOID = "1.3.6.1.2.1.1.3.0"
const generic = "1.3.6.1.6.3.1.1.5"

var builtin = []domain.MIBModule{{Name: "SNMPv2-MIB", Entries: []domain.MIBEntry{
	{Name: "sysUpTime", OID: uptimeOID}, {Name: "snmpTrapOID", OID: trapOID}, {Name: "coldStart", OID: generic + ".1"}, {Name: "warmStart", OID: generic + ".2"}, {Name: "linkDown", OID: generic + ".3"}, {Name: "linkUp", OID: generic + ".4"}, {Name: "authenticationFailure", OID: generic + ".5"}, {Name: "egpNeighborLoss", OID: generic + ".6"},
}}, {Name: "IF-MIB", Entries: []domain.MIBEntry{{Name: "ifIndex", OID: "1.3.6.1.2.1.2.2.1.1"}, {Name: "ifOperStatus", OID: "1.3.6.1.2.1.2.2.1.8", Enum: map[string]string{"1": "up", "2": "down", "3": "testing"}}}}}
var oidPattern = regexp.MustCompile(`^[012](?:\.(?:0|[1-9][0-9]{0,9}))+$`)
var symbol = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9_-]{0,95}$`)
var variable = regexp.MustCompile(`\$\{([a-zA-Z0-9.-]+)\}`)
var sensitive = regexp.MustCompile(`(?i)password|passwd|secret|community|authorization|bearer|token|private.key`)

func oid(s string) bool {
	if len(s) > 512 || strings.Count(s, ".") > 127 || !oidPattern.MatchString(s) {
		return false
	}
	for i, v := range strings.Split(s, ".") {
		n, err := strconv.ParseUint(v, 10, 32)
		if err != nil || i == 1 && s[0] != '2' && n > 39 {
			return false
		}
	}
	return true
}
func prefix(s, p string) bool { return s == p || strings.HasPrefix(s, p+".") }

type program struct {
	entries  map[string]domain.MIBEntry
	rules    []domain.PassiveRule
	patterns map[string]*regexp.Regexp
}

func compile(p domain.PassivePolicy) (*program, error) {
	invalid := apperr.ErrParamInvalid
	prog := &program{entries: map[string]domain.MIBEntry{}, rules: slices.Clone(p.Rules), patterns: map[string]*regexp.Regexp{}}
	if len(p.Modules) > 128 || len(p.Rules) > 128 {
		return nil, invalid
	}
	modules := map[string][]string{}
	for _, m := range slices.Concat(builtin, p.Modules) {
		if _, found := modules[m.Name]; found || !symbol.MatchString(m.Name) || len(m.Imports) > 64 || len(m.Entries) == 0 {
			return nil, invalid
		}
		modules[m.Name] = m.Imports
		names := map[string]bool{}
		for _, e := range m.Entries {
			if !oid(e.OID) || !symbol.MatchString(e.Name) || names[e.Name] || prog.entries[e.OID].Name != "" || len(prog.entries) >= 8192 || len(e.Unit) > 32 || len(e.Bits)+len(e.Enum) > 512 || e.Public && sensitive.MatchString(e.Name) {
				return nil, invalid
			}
			for k, v := range e.Bits {
				n, err := strconv.Atoi(k)
				if err != nil || n < 0 || n >= 8192 || len(v) > 128 {
					return nil, invalid
				}
			}
			for k, v := range e.Enum {
				if _, err := strconv.ParseInt(k, 10, 64); err != nil || len(v) > 128 {
					return nil, invalid
				}
			}
			names[e.Name] = true
			prog.entries[e.OID] = e
		}
	}
	state := map[string]int{}
	var visit func(string) bool
	visit = func(k string) bool {
		deps, ok := modules[k]
		if !ok || state[k] == 1 {
			return false
		}
		if state[k] == 2 {
			return true
		}
		state[k] = 1
		for _, d := range deps {
			if !visit(d) {
				return false
			}
		}
		state[k] = 2
		return true
	}
	for name := range modules {
		if !visit(name) {
			return nil, invalid.WithMessage("MIB 缺少依赖或存在循环")
		}
	}
	ids := map[string]bool{}
	budget := 256
	var check func(domain.PassiveCondition, int) bool
	check = func(c domain.PassiveCondition, d int) bool {
		budget--
		if d > 8 || budget < 0 || len(c.Value) > 256 {
			return false
		}
		switch c.Op {
		case "all", "any", "not":
			if len(c.Children) == 0 || c.Op == "not" && len(c.Children) != 1 {
				return false
			}
			for _, child := range c.Children {
				if !check(child, d+1) {
					return false
				}
			}
			return true
		case "":
			return d == 0 && len(c.Children) == 0 && c.Value == "" && c.OID == ""
		case "regex":
			re, err := regexp.Compile(c.Value)
			if err != nil {
				return false
			}
			prog.patterns[c.Value] = re
		case "eq", "prefix", "contains", "exists":
		case "bit":
			n, err := strconv.Atoi(c.Value)
			if err != nil || n < 0 || n >= 8192 {
				return false
			}
		default:
			return false
		}
		return len(c.Children) == 0 && (oid(c.OID) || p.Protocol == "syslog" && symbol.MatchString(c.OID))
	}
	for _, r := range prog.rules {
		if r.Exact != "" && (r.Prefix != "" || p.Protocol == "snmp" && !oid(r.Exact) || len(r.Exact) > 512) || ids[r.ID] || !symbol.MatchString(r.ID) || !check(r.When, 0) || len(r.Outputs) > 8 || r.Ignore != (len(r.Outputs) == 0) || r.Ignore && r.Continue || r.Prefix != "" && p.Protocol == "snmp" && !oid(r.Prefix) {
			return nil, invalid
		}
		ids[r.ID] = true
		for _, o := range r.Outputs {
			if o.Required < 0 || o.Required > 20 || o.TransientSeconds < 0 || o.TransientSeconds > 86400 || o.Rule != "" && !symbol.MatchString(o.Rule) || len(o.Text) > 512 || o.Text == "" || o.Key == "" || len(o.Key) > 128 || len(o.Resource) > 128 || !slices.Contains([]string{"info", "warning", "critical"}, o.Level) {
				return nil, invalid
			}
		}
	}
	slices.SortFunc(prog.rules, func(a, b domain.PassiveRule) int {
		return cmp.Or(cmp.Compare(b.Priority, a.Priority), cmp.Compare(a.ID, b.ID))
	})
	return prog, nil
}
func (g *program) entry(s string) domain.MIBEntry {
	for {
		if v, ok := g.entries[s]; ok {
			return v
		}
		i := strings.LastIndexByte(s, '.')
		if i < 0 {
			return domain.MIBEntry{}
		}
		s = s[:i]
	}
}
func bit(b []byte, n int) bool { return n >= 0 && n/8 < len(b) && b[n/8]&(128>>uint(n%8)) != 0 }
func (g *program) match(c domain.PassiveCondition, vars []domain.PassiveVariable) bool {
	switch c.Op {
	case "":
		return true
	case "not":
		return !g.match(c.Children[0], vars)
	case "any", "all":
		for _, child := range c.Children {
			if g.match(child, vars) == (c.Op == "any") {
				return c.Op == "any"
			}
		}
		return c.Op == "all"
	}
	for _, v := range vars {
		if v.OID != c.OID || v.Value == "[已脱敏]" {
			continue
		}
		switch c.Op {
		case "eq":
			if v.Value == c.Value || v.Display == c.Value {
				return true
			}
		case "prefix":
			if strings.HasPrefix(v.Value, c.Value) {
				return true
			}
		case "regex":
			if g.patterns[c.Value].MatchString(v.Value) {
				return true
			}
		case "contains":
			if strings.Contains(v.Value, c.Value) {
				return true
			}
		case "exists":
			return true
		case "bit":
			n, _ := strconv.Atoi(c.Value)
			b, _ := hex.DecodeString(v.Hex)
			if bit(b, n) {
				return true
			}
		}
	}
	return false
}
func bounded(s string) string {
	if len(s) > 1024 {
		s = s[:1024]
		for !utf8.ValidString(s) {
			s = s[:len(s)-1]
		}
	}
	return s
}
func (g *program) analyze(s domain.PassiveSample, device *uuid.UUID, status string) domain.PassiveAnalysis {
	a := domain.PassiveAnalysis{Variables: slices.Clone(s.Variables), Status: status, Events: []domain.PassiveOutput{}, Steps: []string{}}
	raw := map[string]string{"oid": s.OID}
	values := map[string]string{"oid": s.OID}
	for i, v := range a.Variables {
		e := g.entry(v.OID)
		v.Label = e.Name
		v.Display = v.Value
		if t, ok := e.Enum[v.Value]; ok {
			v.Display = t
		}
		if v.Hex != "" && len(e.Bits) > 0 {
			b, _ := hex.DecodeString(v.Hex)
			flags := []string{}
			for n, label := range e.Bits {
				pos, _ := strconv.Atoi(n)
				if bit(b, pos) {
					flags = append(flags, label)
				}
			}
			slices.Sort(flags)
			if len(flags) > 0 {
				v.Display = bounded(strings.Join(flags, ", "))
			}
		}
		if e.Unit != "" && v.Value != "[已脱敏]" {
			v.Display += " " + e.Unit
		}
		if _, ok := values[v.OID]; !ok {
			values[v.OID] = v.Display
			raw[v.OID] = v.Value
		} else if raw[v.OID] != v.Value {
			raw[v.OID] = ""
		}
		a.Variables[i] = v
	}
	if device == nil {
		return a
	}
	a.Status = "no_rule"
	if g.entries[s.OID].Name == "" && s.Version != "syslog" {
		a.Status = "no_mib"
	}
	render := func(text string) string {
		return bounded(variable.ReplaceAllStringFunc(text, func(k string) string { return values[k[2:len(k)-1]] }))
	}
	identity := func(text string) string {
		valid := true
		value := variable.ReplaceAllStringFunc(text, func(k string) string {
			v := raw[k[2:len(k)-1]]
			if v == "" || v == "[已脱敏]" {
				valid = false
			}
			return v
		})
		if !valid || len(value) > 256 {
			return ""
		}
		return strings.TrimSpace(value)
	}
	for _, r := range g.rules {
		if r.Exact != "" && r.Exact != s.OID || r.Device != uuid.Nil && r.Device != *device || r.Prefix != "" && !prefix(s.OID, r.Prefix) {
			continue
		}
		if !g.match(r.When, a.Variables) {
			a.Steps = append(a.Steps, r.ID+":miss")
			if len(a.Events) == 0 {
				a.Status = "unmatched"
			}
			continue
		}
		a.Steps = append(a.Steps, r.ID+":hit")
		if r.Ignore {
			a.Status = "ignored"
			a.Events = nil
			return a
		}
		for _, o := range r.Outputs {
			o.Key = identity(o.Key)
			o.Text = render(o.Text)
			o.Resource = identity(o.Resource)
			if o.Key == "" || o.Text == "" {
				a.Steps = append(a.Steps, r.ID+":missing_value")
				continue
			}
			a.Status = "matched"
			a.Events = append(a.Events, o)
			if len(a.Events) >= 16 {
				return a
			}
		}
		if !r.Continue {
			break
		}
	}
	return a
}
