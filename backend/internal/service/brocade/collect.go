// Package brocade normalizes a single physical switch and its logical fabrics.
package brocade

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"infranexus/internal/domain"
)

type acquisition struct {
	hardware []domain.ObservedPart
	ctx      context.Context
	reader   domain.FOSReader
	objects  []domain.LogicalObject
	metrics  []domain.ObservedMetricReading
	online   int
	ports    map[string]bool
	wwns     map[string]bool
}

func (a *acquisition) read(resource string, fid int, target any) error {
	body, err := a.reader.ReadFOS(a.ctx, "/rest/running/brocade-"+resource, fid)
	if err != nil {
		return err
	}
	if json.Unmarshal(body, target) != nil {
		return fmt.Errorf("invalid FOS object %s (fid %d)", resource, fid)
	}
	return nil
}

type logicalSwitch struct {
	Name     string
	Firmware string `json:"firmware-version"`
	FID      *int   `json:"vf-id"`
	Domain   int    `json:"domain-id"`
}

func (a *acquisition) identity(fid int) (logicalSwitch, error) {
	var switches []logicalSwitch
	if err := a.read("fibrechannel-switch/fibrechannel-switch", fid, &switches); err != nil {
		return logicalSwitch{}, err
	}
	if len(switches) != 1 || switches[0].FID == nil || switches[0].Name == "" || switches[0].Firmware == "" {
		return logicalSwitch{}, errors.New("incomplete logical switch identity")
	}
	sw := switches[0]
	if fid != 0 && *sw.FID != fid {
		return logicalSwitch{}, errors.New("logical switch FID mismatch")
	}
	return sw, nil
}

// Collect assembles a complete observation before publishing. A missing required
// response must not replace an older snapshot with an apparently empty fabric.
func Collect(ctx context.Context, r domain.FOSReader, at time.Time, expectedSerial string) (domain.FOSSnapshot, error) {
	return collect(ctx, r, at, expectedSerial, "")
}

var errIdentity = errors.New("invalid or mismatched chassis identity")

func collect(ctx context.Context, r domain.FOSReader, at time.Time, expectedSerial string, cap domain.Capability) (domain.FOSSnapshot, error) {
	var empty domain.FOSSnapshot
	a := acquisition{ctx: ctx, reader: r, ports: map[string]bool{}, wwns: map[string]bool{}}
	var chassis struct {
		Model  string `json:"product-name"`
		Serial string `json:"serial-number"`
		VF     *bool  `json:"vf-enabled"`
	}
	if err := a.read("chassis/chassis", 0, &chassis); err != nil {
		return empty, err
	}
	if chassis.Model == "" || chassis.Serial == "" || chassis.VF == nil || at.IsZero() || expectedSerial != "" && chassis.Serial != expectedSerial {
		return empty, errIdentity
	}
	if cap == domain.Probe {
		return empty, nil
	}
	if cap == domain.Alerts {
		var logs []domain.FOSLogEntry
		if err := a.read("logging/error-log", 0, &logs); err != nil {
			return empty, err
		}
		return domain.FOSSnapshot{Events: logs}, nil
	}
	base, err := a.identity(0)
	if err != nil {
		return empty, err
	}
	info := map[string]string{"model": chassis.Model}
	obs := domain.EquipmentObservation{ObservedAt: at, Source: "Brocade FOS REST", Firmware: base.Firmware, Health: "unknown", SystemInfo: info}
	if cap == domain.Health || cap == "" {
		health, err := a.health(info)
		if err != nil {
			return empty, err
		}
		obs.Health = health
		if cap == domain.Health {
			snapshot := domain.FOSSnapshot{Observation: obs}
			if domain.ValidHardware(a.hardware) {
				snapshot.Hardware = &a.hardware
			}
			return snapshot, nil
		}
	}
	scopes := []int{0}
	if *chassis.VF {
		var logical []struct {
			FID int `json:"fabric-id"`
		}
		if err = a.read("fibrechannel-logical-switch/fibrechannel-logical-switch", 0, &logical); err != nil {
			return empty, err
		}
		scopes = nil
		for _, v := range logical {
			if v.FID < 1 || v.FID > 128 || slices.Contains(scopes, v.FID) {
				return empty, errors.New("invalid fabric inventory")
			}
			scopes = append(scopes, v.FID)
		}
		if !slices.Contains(scopes, *base.FID) {
			return empty, errors.New("default fabric missing")
		}
		slices.Sort(scopes)
	} else if *base.FID != -1 {
		return empty, errors.New("unexpected non-VF identifier")
	}
	for _, fid := range scopes {
		sw := base
		if fid > 0 {
			sw, err = a.identity(fid)
			if err != nil {
				return empty, err
			}
			if fid == *base.FID && sw.Name != base.Name {
				return empty, errors.New("default fabric identity conflict")
			}
		}
		if cap == domain.Performance {
			var ports []struct {
				Name   string
				Status *int `json:"operational-status"`
			}
			if err := a.read("interface/fibrechannel", fid, &ports); err != nil {
				return empty, err
			}
			for _, port := range ports {
				if port.Name == "" || a.ports[port.Name] || port.Status == nil {
					return empty, errors.New("invalid port inventory")
				}
				a.ports[port.Name] = true
				if *port.Status == 2 {
					a.online++
				}
			}
			continue
		}
		if err = a.fabric(fid, sw); err != nil {
			return empty, err
		}
	}
	if len(a.ports) == 0 {
		return empty, errors.New("no physical ports")
	}
	info["ports"] = strconv.Itoa(len(a.ports))
	info["fabrics"] = strconv.Itoa(len(scopes))
	if cap == "" || cap == domain.Configuration {
		// The two verified fixed platforms report their base board at slot zero.
		if (chassis.Model == "g620" && base.Firmware == "v9.1.1d2") || (chassis.Model == "6510" && base.Firmware == "v8.2.3e2") {
			var blades []struct {
				Slot  *int   `json:"slot-number"`
				Type  string `json:"blade-type"`
				State string `json:"blade-state"`
				Count *int   `json:"fc-port-count"`
			}
			if err := a.read("fru/blade", 0, &blades); err != nil {
				return empty, err
			}
			if len(blades) != 1 || blades[0].Slot == nil || *blades[0].Slot != 0 || blades[0].Count == nil || *blades[0].Count != len(a.ports) || blades[0].Type != "sw blade" {
				return empty, errors.New("inconsistent fixed switch inventory")
			}
			info["blade.0"] = blades[0].Type
			info["blade.0.state"] = blades[0].State
			info["blade.0.ports"] = strconv.Itoa(*blades[0].Count)
		}
		slices.SortFunc(a.objects, func(x, y domain.LogicalObject) int {
			return cmp.Or(strings.Compare(x.Context, y.Context), strings.Compare(x.Kind, y.Kind), strings.Compare(x.Name, y.Name))
		})

		obs.LogicalConfig = &a.objects
		if cap == domain.Configuration {
			return domain.FOSSnapshot{Observation: obs}, nil
		}
	}
	if err = a.optics(info); err != nil {
		return empty, err
	}
	var stats []struct {
		Name string
		CRC  *uint64 `json:"in-crc-errors"`
		Rate *uint64 `json:"in-rate"`
	}
	if err = a.read("interface/fibrechannel-statistics", 0, &stats); err != nil {
		return empty, err
	}
	seen := map[string]bool{}
	for _, s := range stats {
		if !a.ports[s.Name] || seen[s.Name] {
			return empty, errors.New("statistics port mismatch")
		}
		seen[s.Name] = true
		if s.CRC != nil {
			a.metric("port_crc_errors", s.Name, float64(*s.CRC))
		}
		if s.Rate != nil {
			// FOS 9.1.1 documents instantaneous FC words/s. Do not infer
			// the unit for earlier revisions from an identical field name.
			if strings.HasPrefix(base.Firmware, "v9.1.1") {
				a.metric("port_rx_rate", s.Name, float64(*s.Rate)*32/1e6)
			} else {
				a.metric("fos_in_rate_raw", s.Name, float64(*s.Rate))
			}
		}
	}
	a.metric("online_ports", "device", float64(a.online))
	obs.Metrics = &a.metrics
	if cap == domain.Performance {
		return domain.FOSSnapshot{Observation: obs, StatisticsPorts: len(stats)}, nil
	}
	var logs []domain.FOSLogEntry
	if err = a.read("logging/error-log", 0, &logs); err != nil {
		return empty, err
	}
	return domain.FOSSnapshot{Observation: obs, Events: logs, StatisticsPorts: len(stats)}, nil
}

func (a *acquisition) health(info map[string]string) (string, error) {
	var report struct {
		Health string `json:"switch-health"`
	}
	if err := a.read("maps/switch-status-policy-report", 0, &report); err != nil {
		return "", err
	}
	health := report.Health
	if !slices.Contains([]string{"healthy", "degraded", "critical"}, health) {
		health = "unknown"
	}
	for _, component := range []string{"fan", "power-supply"} {
		var units []struct {
			Number       int    `json:"unit-number"`
			State        string `json:"operational-state"`
			Serial       string `json:"serial-number"`
			VendorSerial string `json:"vendor-serial-number"`
			Part         string `json:"part-number"`
			VendorPart   string `json:"vendor-part-number"`
			Revision     string `json:"vendor-revision-number"`
		}
		if err := a.read("fru/"+component, 0, &units); err != nil {
			return "", err
		}
		info[component] = strconv.Itoa(len(units))
		for _, unit := range units {
			info[component+"."+strconv.Itoa(unit.Number)] = unit.State
			a.hardware = append(a.hardware, domain.ObservedPart{Kind: component, Slot: strconv.Itoa(unit.Number), Serial: strings.TrimSpace(cmp.Or(unit.Serial, unit.VendorSerial)), Model: strings.TrimSpace(cmp.Or(unit.Part, unit.VendorPart)), Revision: strings.TrimSpace(unit.Revision)})
		}
	}
	return health, nil
}

func (a *acquisition) metric(key, subject string, value float64) {
	a.metrics = append(a.metrics, domain.ObservedMetricReading{Key: key, Subject: subject, Value: value})
}

// Keep the original media measurements without assuming dBm. Module presence
// is observational only and does not mutate the procurement inventory.
func (a *acquisition) optics(info map[string]string) error {
	var media []struct {
		Name string
		RX   *float64 `json:"rx-power"`
		TX   *float64 `json:"tx-power"`
	}
	if err := a.read("media/media-rdp", 0, &media); err != nil {
		return err
	}
	seen := map[string]bool{}
	for _, m := range media {
		port := strings.TrimPrefix(m.Name, "fc/")
		if !a.ports[port] || seen[port] {
			return errors.New("invalid optical port reference")
		}
		seen[port] = true
		if m.RX != nil {
			a.metric("fos_rx_power_raw", port, *m.RX)
		}
		if m.TX != nil {
			a.metric("fos_tx_power_raw", port, *m.TX)
		}
	}
	info["optical_media"] = strconv.Itoa(len(seen))
	return nil
}
