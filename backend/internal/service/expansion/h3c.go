package expansion

import (
	"infranexus/internal/domain"
	"strconv"
	"strings"
	"time"
)

type ref struct {
	Path string `json:"@odata.id"`
}
type node struct {
	DriveCount      *int `json:"Drives@odata.count"`
	ControllerCount *int `json:"StorageControllers@odata.count"`
	ref
	Id, MemberId, Name, Model, SerialNumber, PartNumber, Revision, FirmwareVersion, ReadingUnits string
	CapacityMiB, CapacityBytes, TotalCores, TotalThreads                                         *uint64
	Reading, ReadingCelsius, PowerConsumedWatts                                                  *float64
	Status                                                                                       struct{ State, Health string }
	Links                                                                                        struct {
		Chassis, Drives []ref
		DriveCount      *int `json:"Drives@odata.count"`
	}
	Storage, Volumes, NetworkPorts                                      ref
	ProcessorSummary, MemorySummary                                     struct{ Count *int }
	StorageControllers, Fans, Temperatures, PowerSupplies, PowerControl []node
	Oem                                                                 struct {
		Public struct {
			SerialNumber, FirmwareVersion, VolumeRaidLevel string
			NetworkTechnology                              []string
		}
	}
}

func (a archive) resource(path string, dst any) error {
	if a.live != nil {
		return a.live.get(path, dst)
	}
	return a.decode("raw/GET"+strings.ReplaceAll(path, "/", "_")+"_200.json", dst)
}
func (a archive) members(path string) ([]node, error) {
	var index struct {
		ref
		Count   *int `json:"Members@odata.count"`
		Members []ref
		Next    string `json:"Members@odata.nextLink"`
	}
	if err := a.resource(path, &index); err != nil {
		return nil, err
	}
	if index.Path != path || index.Next != "" || index.Count == nil || *index.Count != len(index.Members) || index.Members == nil || len(index.Members) > 512 {
		return nil, ErrCapture
	}
	result := []node{}
	seen := map[string]bool{}
	for _, member := range index.Members {
		id, ok := strings.CutPrefix(member.Path, path+"/")
		if !ok || !memberID.MatchString(id) || id == "." || id == ".." || seen[id] {
			return nil, ErrIdentity
		}
		seen[id] = true
		var item node
		if err := a.resource(member.Path, &item); err != nil {
			return nil, err
		}
		if item.Id != id || item.Path != member.Path {
			return nil, ErrIdentity
		}
		result = append(result, item)
	}
	return result, nil
}

const chassisPath = "/redfish/v1/Chassis/1"

func (a archive) r4900() (*Capture, error) {
	var at time.Time
	var err error
	if a.live != nil {
		at = a.live.at
	} else {
		at, err = a.timestamp("device.json")
	}
	if err != nil {
		return nil, err
	}
	devices, err := a.members(systems)
	if err != nil {
		return nil, err
	}
	if len(devices) != 1 {
		return nil, ErrIdentity
	}
	s := devices[0]
	if s.Model != "UniServer R4900 G5" || len(s.Links.Chassis) != 1 || s.Links.Chassis[0].Path != chassisPath || s.Storage.Path != s.Path+"/Storages" {
		return nil, ErrIdentity
	}
	var chassis node
	if err = a.resource(chassisPath, &chassis); err != nil {
		return nil, err
	}
	if chassis.Path != chassisPath || chassis.SerialNumber != s.SerialNumber || !validID(s.SerialNumber) {
		return nil, ErrIdentity
	}
	if a.live != nil && s.SerialNumber != a.live.serial {
		return nil, ErrIdentity
	}
	if a.live != nil && a.live.cap == domain.Probe {
		return snapshot(Redfish, s.SerialNumber, Redfish, at), nil
	}
	var sys system
	if err = a.resource(s.Path, &sys); err != nil {
		return nil, err
	}
	if sys.Path != s.Path || sys.SerialNumber != s.SerialNumber {
		return nil, ErrIdentity
	}
	summary, err := summarize(&sys, at)
	if err != nil {
		return nil, err
	}
	c := snapshot(Redfish, s.SerialNumber, Redfish, at)
	c.Observation.SystemInfo = summary.SystemInfo
	c.Observation.Health = summary.Health
	c.Observation.Firmware = summary.Firmware
	info := c.Observation.SystemInfo
	if summary.Firmware == "" {
		return nil, ErrCapture
	}
	if a.live != nil && a.live.cap == domain.Performance {
		return c, a.sensors(c)
	}
	var memory uint64
	for _, section := range []struct {
		path, kind string
		count      *int
	}{{s.Path + "/Processors", "cpu", s.ProcessorSummary.Count}, {s.Path + "/Memory", "memory", s.MemorySummary.Count}, {chassisPath + "/Drives", "disk", nil}} {
		items, e := a.members(section.path)
		if e != nil {
			return nil, e
		}
		if section.kind != "disk" && (section.count == nil || *section.count != len(items)) {
			return nil, ErrCapture
		}
		for _, x := range items {
			if x.Status.State == "Absent" {
				return nil, ErrCapture
			}
			model := x.Model
			if section.kind == "memory" {
				model = x.PartNumber
			}
			c.part(section.kind, x.Id, x.SerialNumber, model, x.Revision)
			prefix := section.kind + "." + x.Id + "."
			if x.Status.Health != "" {
				info[prefix+"health"] = x.Status.Health
			}
			if x.CapacityMiB != nil {
				info[prefix+"capacity_mib"] = strconv.FormatUint(*x.CapacityMiB, 10)
				memory += *x.CapacityMiB
			}
			if x.TotalCores != nil {
				info[prefix+"cores"] = strconv.FormatUint(*x.TotalCores, 10)
			}
			if x.TotalThreads != nil {
				info[prefix+"threads"] = strconv.FormatUint(*x.TotalThreads, 10)
			}
			if x.CapacityBytes != nil {
				info[prefix+"capacity_bytes"] = strconv.FormatUint(*x.CapacityBytes, 10)
			}
		}
	}
	if total := info["memory_gib"]; total != "" && total != strconv.FormatFloat(float64(memory)/1024, 'f', -1, 64) {
		return nil, ErrCapture
	}
	if err = a.raid(c, s.Storage.Path); err != nil {
		return nil, err
	}
	if err = a.network(c); err != nil {
		return nil, err
	}
	if err = a.sensors(c); err != nil {
		return nil, err
	}
	return c, nil
}
func (a archive) raid(c *Capture, path string) error {
	stores, err := a.members(path)
	if err != nil {
		return err
	}
	disks := map[string]bool{}
	for _, p := range c.Parts {
		if p.Kind == "disk" {
			disks[chassisPath+"/Drives/"+p.Slot] = true
		}
	}
	for _, s := range stores {
		if err = a.checkCounts("schema/GET"+strings.ReplaceAll(s.Path, "/", "_")+"_200.json", map[string]int{"StorageControllers": len(s.StorageControllers)}); err != nil {
			return err
		}
		var refs struct{ Drives []ref }
		if err := a.resource(s.Path, &refs); err != nil {
			return err
		}
		if s.ControllerCount == nil || *s.ControllerCount != len(s.StorageControllers) || s.DriveCount == nil || *s.DriveCount != len(refs.Drives) {
			return ErrCapture
		}
		connected := map[string]bool{}
		for _, r := range refs.Drives {
			if !disks[r.Path] || connected[r.Path] {
				return ErrIdentity
			}
			connected[r.Path] = true
		}
		for _, ctrl := range s.StorageControllers {
			if !validID(ctrl.MemberId) {
				return ErrIdentity
			}
			c.part("raid", s.Id+"/"+ctrl.MemberId, ctrl.SerialNumber, ctrl.Model, ctrl.FirmwareVersion)
		}
		if s.Volumes.Path != s.Path+"/Volumes" {
			return ErrIdentity
		}
		volumes, e := a.members(s.Volumes.Path)
		if e != nil {
			return e
		}
		for _, v := range volumes {
			attrs := map[string]string{}
			if v.CapacityBytes != nil {
				attrs["capacity_bytes"] = strconv.FormatUint(*v.CapacityBytes, 10)
			}
			if level := v.Oem.Public.VolumeRaidLevel; level != "" {
				attrs["raid_level"] = level
			}
			members := []string{}
			seen := map[string]bool{}
			for _, d := range v.Links.Drives {
				if !connected[d.Path] || seen[d.Path] {
					return ErrIdentity
				}
				seen[d.Path] = true
				members = append(members, strings.TrimPrefix(d.Path, chassisPath+"/Drives/"))
			}
			if len(members) == 0 || v.Links.DriveCount == nil || *v.Links.DriveCount != len(members) {
				return ErrCapture
			}
			c.object("raid_volume", s.Id+"/"+v.Id, attrs, members...)
		}
	}
	return nil
}
func (a archive) network(c *Capture) error {
	cards, err := a.members(chassisPath + "/NetworkAdapters")
	if err != nil {
		return err
	}
	for _, x := range cards {
		pub := x.Oem.Public
		if x.NetworkPorts.Path != x.Path+"/NetworkPorts" || len(pub.NetworkTechnology) != 1 || pub.NetworkTechnology[0] != "Ethernet" {
			return ErrCapture
		}
		c.part("nic", x.Id, pub.SerialNumber, x.Model, pub.FirmwareVersion)
		ports, e := a.members(x.NetworkPorts.Path)
		if e != nil {
			return e
		}
		c.Counts["ethernet_port"] += len(ports)
	}
	c.Observation.SystemInfo["hba_wwpn"] = "unknown"
	return nil
}
func (a archive) sensors(c *Capture) error {
	var thermal, power node
	for path, out := range map[string]*node{chassisPath + "/Thermal": &thermal, chassisPath + "/Power": &power} {
		if err := a.resource(path, out); err != nil {
			return err
		}
		if out.Path != path {
			return ErrIdentity
		}
	}
	if err := a.checkCounts("schema/GET_redfish_v1_Chassis_1_Power_200.json", map[string]int{"PowerSupplies": len(power.PowerSupplies)}); err != nil {
		return err
	}
	if err := a.checkCounts("schema/GET_redfish_v1_Chassis_1_Thermal_200.json", map[string]int{"Fans": len(thermal.Fans), "Temperatures": len(thermal.Temperatures)}); err != nil {
		return err
	}
	for _, x := range power.PowerSupplies {
		c.part("power-supply", x.MemberId, x.SerialNumber, x.Model, x.FirmwareVersion)
	}
	if len(power.PowerControl) == 1 && power.PowerControl[0].PowerConsumedWatts != nil {
		c.metric("system_power", "device", *power.PowerControl[0].PowerConsumedWatts)
	}
	for _, x := range thermal.Fans {
		c.part("fan", x.MemberId, x.SerialNumber, x.PartNumber, "")
		if x.Reading != nil && x.ReadingUnits == "RPM" {
			c.metric("fan_speed", x.MemberId, *x.Reading)
		}
	}
	for _, x := range thermal.Temperatures {
		if x.Status.State == "Disabled" || x.ReadingCelsius == nil {
			continue
		}
		key := "temperature"
		if strings.Contains(strings.ToLower(x.Name), "inlet") {
			key = "inlet_temperature"
		}
		c.metric(key, x.MemberId, *x.ReadingCelsius)
		c.Counts["temperature"]++
	}
	return nil
}
