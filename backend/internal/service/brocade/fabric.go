package brocade

import (
	"errors"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"infranexus/internal/domain"
)

var portWWN = regexp.MustCompile(`(?i)^[0-9a-f]{2}(:[0-9a-f]{2}){7}$`)

type zone struct {
	Name    string `json:"zone-name"`
	Entries struct {
		Names     []string `json:"entry-name"`
		Principal []string `json:"principal-entry-name"`
	} `json:"member-entry"`
	Type int `json:"zone-type"`
}

type definedConfig struct {
	Zones   []zone `json:"zone"`
	Aliases []struct {
		Name    string `json:"alias-name"`
		Entries struct {
			Names []string `json:"alias-entry-name"`
		} `json:"member-entry"`
	} `json:"alias"`
	Configs []struct {
		Name    string `json:"cfg-name"`
		Members struct {
			Names []string `json:"zone-name"`
		} `json:"member-zone"`
	} `json:"cfg"`
}

func (a *acquisition) fabric(fid int, sw logicalSwitch) error {
	var ports []struct {
		Name         string
		WWN          string `json:"wwn"`
		Role         string `json:"port-type-string"`
		Type         *int   `json:"port-type"`
		Trunk        *int   `json:"trunk-port-enabled"`
		Index        *int
		DefaultIndex *int   `json:"default-index"`
		State        string `json:"physical-state"`
		Status       *int   `json:"operational-status"`
		Speed        *uint64
		Licensed     *bool  `json:"pod-license-status"`
		LicenseState string `json:"pod-license-state"`
	}
	var defined definedConfig
	var active struct {
		Name  string `json:"cfg-name"`
		Zones []zone `json:"enabled-zone"`
	}
	var ns []struct {
		FabricPort string `json:"fabric-port-name"`
		PortIndex  *int   `json:"port-index"`
		WWPN       string `json:"port-name"`
		Node       string `json:"node-name"`
		Features   string `json:"fc4-features"`
	}
	var switches []struct {
		Name   string
		Domain int `json:"domain-id"`
	}
	for _, req := range []struct {
		key string
		dst any
	}{
		{"interface/fibrechannel", &ports},
		{"zone/defined-configuration", &defined},
		{"zone/effective-configuration", &active},
		{"name-server/fibrechannel-name-server", &ns},
		{"fabric/fabric-switch", &switches},
	} {
		if err := a.read(req.key, fid, req.dst); err != nil {
			return err
		}
	}
	if defined.Zones == nil || defined.Aliases == nil || defined.Configs == nil || active.Zones == nil || len(active.Zones) > 0 && active.Name == "" {
		return errors.New("incomplete zoning configuration")
	}
	start := len(a.objects)
	add := func(kind, name string, members []string, attrs map[string]string) {
		slices.Sort(members)
		o := domain.LogicalObject{Kind: kind, Name: name, Context: sw.Name, Members: members, Attributes: attrs}
		if fid > 0 {
			o.FID = &fid
		}
		a.objects = append(a.objects, o)
	}
	for _, s := range switches {
		add("fabric", s.Name, nil, map[string]string{"domain": strconv.Itoa(s.Domain)})
	}
	for _, p := range ports {
		if p.Name == "" || a.ports[p.Name] || p.Status == nil {
			return errors.New("missing or duplicate physical port")
		}
		a.ports[p.Name] = true
		if *p.Status == 2 {
			a.online++
		}
		attrs := map[string]string{"physical-state": p.State, "operational-status": strconv.Itoa(*p.Status), "domain": strconv.Itoa(sw.Domain)}
		if p.Speed != nil {
			attrs["speed"] = strconv.FormatFloat(float64(*p.Speed)/1e9, 'f', -1, 64)
		}
		if p.WWN != "" {
			key := strings.ToLower(p.WWN)
			if !portWWN.MatchString(key) || a.wwns[key] {
				return errors.New("invalid or duplicate FOS port WWN")
			}
			a.wwns[key] = true
			attrs["wwpn"] = key
		}
		if p.Role != "" {
			attrs["port-type-string"] = p.Role
		}
		if p.Type != nil {
			attrs["port-type"] = strconv.Itoa(*p.Type)
		}
		if p.Trunk != nil {
			attrs["trunk-port-enabled"] = strconv.Itoa(*p.Trunk)
		}
		if p.Index != nil && *p.Index < 0 || p.DefaultIndex != nil && *p.DefaultIndex < 0 {
			return errors.New("negative FOS port index")
		}
		if p.Licensed != nil {
			attrs["pod-license-status"] = strconv.FormatBool(*p.Licensed)
		}
		if p.LicenseState != "" {
			attrs["pod-license-state"] = p.LicenseState
		}
		if p.Index != nil {
			attrs["index"] = strconv.Itoa(*p.Index)
		}
		if p.DefaultIndex != nil {
			attrs["default-index"] = strconv.Itoa(*p.DefaultIndex)
		}
		add("port", p.Name, nil, attrs)
	}
	for _, entry := range ns {
		role := "unknown"
		features := strings.ToLower(entry.Features)
		initiator, target := strings.Contains(features, "initiator"), strings.Contains(features, "target")
		if initiator && !target {
			role = "initiator"
		} else if target && !initiator {
			role = "target"
		}
		attrs := map[string]string{"role": role, "node": entry.Node, "fc4-features": entry.Features}
		if entry.FabricPort != "" {
			attrs["fabric-port-name"] = entry.FabricPort
		}
		if entry.PortIndex != nil {
			attrs["port-index"] = strconv.Itoa(*entry.PortIndex)
		}
		add("endpoint", entry.WWPN, nil, attrs)
	}
	for _, alias := range defined.Aliases {
		add("alias", alias.Name, alias.Entries.Names, nil)
	}
	for _, cfg := range defined.Configs {
		add("defined_config", cfg.Name, cfg.Members.Names, nil)
	}
	addZone := func(kind string, z zone) {
		attrs := map[string]string{"zone-type": strconv.Itoa(z.Type)}
		if len(z.Entries.Principal) > 0 {
			slices.Sort(z.Entries.Principal)
			attrs["principal"] = strings.Join(z.Entries.Principal, ";")
		}
		add(kind, z.Name, z.Entries.Names, attrs)
	}
	for _, z := range defined.Zones {
		addZone("zone", z)
	}
	var enabled []string
	for _, z := range active.Zones {
		addZone("effective_zone", z)
		enabled = append(enabled, z.Name)
	}
	if active.Name != "" {
		add("active_config", active.Name, enabled, nil)
	}
	seen := map[[2]string]bool{}
	for _, obj := range a.objects[start:] {
		key := [2]string{obj.Kind, obj.Name}
		if obj.Name == "" || seen[key] {
			return errors.New("inconsistent FOS logical object")
		}
		seen[key] = true
	}
	return nil
}
