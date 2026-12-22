package expansion

import (
	"encoding/json"
	"io/fs"
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"infranexus/internal/domain"
)

type ocean struct {
	archive
	prefix string
}
type arrayInfo struct {
	ID, ProductModeString, ProductVersion, HealthStatus, SectorSize, StoragePoolCapacity, StoragePoolFreeCapacity, StoragePoolUsedCapacity, StoragePoolRawCapacity string
}
type resource struct {
	ID, Name, Location, Model, Sn, SerialNumber, FirmwareVer, WWN, ParentID, HealthStatus string
	Sectors, SectorSize, Capacity, UserFreeCapacity, UserTotalCapacity                    string
	HostGroupID, LunGroupID, HostNumber, LunNumber                                        string
}

type envelope struct {
	Data  json.RawMessage
	Error struct{ Code *int }
}

func (a archive) huawei(file string, dst any) error {
	var env envelope
	if err := a.decode(file, &env); err != nil {
		return err
	}
	return env.load(dst)
}
func (o ocean) response(key string, dst any) error {
	var env envelope
	if err := o.live.get("/deviceManager/rest/"+o.live.serial+"/"+key, &env); err != nil {
		return err
	}
	return env.load(dst)
}
func (env envelope) load(dst any) error {
	if env.Error.Code == nil || *env.Error.Code != 0 || string(env.Data) == "null" || json.Unmarshal(env.Data, dst) != nil {
		return ErrCapture
	}
	return nil
}
func (o ocean) get(key string, dst any) error {
	if o.live != nil {
		return o.online(key, dst)
	}
	return o.huawei(o.prefix+key+"_200.json", dst)
}
func bytesFromSectors(value, sector string) (string, error) {
	v, err := strconv.ParseUint(value, 10, 64)
	s, e := strconv.ParseUint(sector, 10, 64)
	if err != nil || e != nil || s == 0 || v > math.MaxUint64/s {
		return "", ErrCapture
	}
	return strconv.FormatUint(v*s, 10), nil
}

var arrayFile = regexp.MustCompile(`^GET_deviceManager_rest_([A-Za-z0-9-]{1,128})_system_200\.json$`)

func (a archive) dorado() (*Capture, error) {
	const folder = "core/dorado6000-01/"
	at, err := a.timestamp(folder + "device.json")
	if err != nil {
		return nil, err
	}
	files, err := fs.ReadDir(a.root, folder+"raw")
	if err != nil {
		return nil, ErrCapture
	}
	var id string
	for _, f := range files {
		if m := arrayFile.FindStringSubmatch(f.Name()); m != nil {
			if id != "" {
				return nil, ErrIdentity
			}
			id = m[1]
		}
	}
	if id == "" {
		return nil, ErrIdentity
	}
	o := ocean{a, folder + "raw/GET_deviceManager_rest_" + id + "_"}
	return o.inventory(id, at)
}
func (o ocean) inventory(id string, at time.Time) (*Capture, error) {
	var err error
	var sys arrayInfo
	if err = o.get("system", &sys); err != nil {
		return nil, err
	}
	if sys.ID != id || sys.ProductModeString != "OceanStor Dorado 6000" || sys.ProductVersion != "V600R005C50" {
		return nil, ErrIdentity
	}
	c := snapshot(OceanStor, id, OceanStor, at)
	if o.live != nil {
		switch o.live.cap {
		case domain.Probe:
			return c, nil
		case domain.Alerts:
			return c, o.alarms(c)
		}
	}
	obs := &c.Observation
	obs.Firmware = sys.ProductVersion
	obs.SystemInfo["model"] = sys.ProductModeString
	if sys.HealthStatus == "1" {
		obs.Health = "healthy"
	}
	obs.SystemInfo["health_code"] = sys.HealthStatus
	for k, v := range map[string]string{"pool_total_bytes": sys.StoragePoolCapacity, "pool_free_bytes": sys.StoragePoolFreeCapacity, "pool_used_bytes": sys.StoragePoolUsedCapacity, "pool_raw_bytes": sys.StoragePoolRawCapacity} {
		n, e := bytesFromSectors(v, sys.SectorSize)
		if e != nil {
			return nil, e
		}
		obs.SystemInfo[k] = n
	}
	inventory := map[string][]resource{}
	byID := map[string]map[string]bool{}
	keys := []string{"controller", "disk", "fc_port", "storagepool", "lun", "host", "hostgroup", "lungroup", "mappingview_range_0-100"}
	if o.live != nil {
		switch o.live.cap {
		case domain.Health:
			keys = keys[:3]
		case domain.Performance:
			keys = []string{"storagepool"}
		}
	}
	for _, key := range keys {
		var rows []resource
		if err = o.get(key, &rows); err != nil {
			return nil, err
		}
		schema := strings.Replace(o.prefix, "/raw/", "/schema/", 1) + key + "_200.json"
		if err = o.checkCounts(schema, map[string]int{"data": len(rows)}); err != nil {
			return nil, err
		}
		if len(rows) == 0 || len(rows) >= 10000 || key == "mappingview_range_0-100" && len(rows) >= 100 {
			return nil, ErrCapture
		}
		seen := map[string]bool{}
		for _, r := range rows {
			if !validID(r.ID) || seen[r.ID] {
				return nil, ErrIdentity
			}
			seen[r.ID] = true
		}
		inventory[key] = rows
		byID[key] = seen
	}
	seen := map[string]bool{}
	for _, key := range []string{"controller", "disk", "fc_port", "storagepool", "lun", "host"} {
		for _, r := range inventory[key] {
			if r.HealthStatus != "" && r.HealthStatus != "1" {
				c.Counts["health_unconfirmed"]++
			}
			switch key {
			case "controller", "disk":
				serial := r.Sn
				if key == "disk" {
					serial = r.SerialNumber
				}
				if !validID(serial) || seen[key+":"+serial] {
					return nil, ErrIdentity
				}
				seen[key+":"+serial] = true
				c.part(key, r.Location, serial, r.Model, r.FirmwareVer)
				if key == "disk" {
					size, e := bytesFromSectors(r.Sectors, r.SectorSize)
					if e != nil {
						return nil, e
					}
					obs.SystemInfo["disk."+r.Location+".bytes"] = size
				}
			case "fc_port":
				w := strings.ToLower(r.WWN)
				if !portIdentifier.MatchString(w) || seen[w] || !validID(r.Location) {
					return nil, ErrIdentity
				}
				seen[w] = true
				c.object("fc_port", r.ID, map[string]string{"location": r.Location, "wwpn": w, "module_id": r.ParentID})
			case "storagepool":
				total, e := bytesFromSectors(r.UserTotalCapacity, sys.SectorSize)
				if e != nil {
					return nil, e
				}
				free, e := bytesFromSectors(r.UserFreeCapacity, sys.SectorSize)
				if e != nil {
					return nil, e
				}
				c.object("pool", r.ID, map[string]string{"label": r.Name, "capacity_bytes": total})
				n, _ := strconv.ParseFloat(free, 64)
				c.metric("pool_free_bytes", r.ID, n)
			case "lun":
				size, e := bytesFromSectors(r.Capacity, r.SectorSize)
				if e != nil || !byID["storagepool"][r.ParentID] {
					return nil, ErrCapture
				}
				c.object("volume", r.ID, map[string]string{"label": r.Name, "pool_id": r.ParentID, "capacity_bytes": size, "wwn": r.WWN})
			case "host":
				c.object("host", r.ID, map[string]string{"label": r.Name})
			}
		}
	}
	if c.Counts["health_unconfirmed"] > 0 {
		obs.Health = "unknown"
	}
	if o.live != nil {
		if o.live.cap == domain.Configuration {
			c.Observation.SystemInfo["relations_at"] = at.Format(time.RFC3339)
			err = o.groups(c, inventory, byID)
		}
		return c, err
	}
	if err = o.checkRelations(inventory); err != nil {
		return nil, err
	}
	if err = o.groups(c, inventory, byID); err != nil {
		return nil, err
	}
	if err = o.alarms(c); err != nil {
		return nil, err
	}
	c.RawIndicators, err = o.performance(c.Serial, inventory)
	if err != nil {
		return nil, err
	}
	c.History, err = o.history(c.Serial)
	if err != nil {
		return nil, err
	}
	return c, nil
}

var portIdentifier = regexp.MustCompile(`^[0-9a-f]{16}$`)

func (o ocean) groups(c *Capture, inventory map[string][]resource, byID map[string]map[string]bool) error {
	var err error
	if o.live == nil {
		var sys arrayInfo
		if err := o.huawei("relationships/raw/GET_system_200.json", &sys); err != nil {
			return err
		}
		if sys.ID != c.Serial || sys.ProductVersion != c.Observation.Firmware {
			return ErrIdentity
		}
		at, err := o.timestamp("relationships/device.json")
		if err != nil {
			return err
		}
		c.RelationsAt = at
		c.Observation.SystemInfo["relations_at"] = at.Format("2006-01-02T15:04:05Z07:00")
	}
	for _, g := range []struct{ resource, kind, prefix, code string }{{"host", "host_group", "hg", "14"}, {"lun", "lun_group", "lg", "256"}} {
		for _, row := range inventory[g.resource+"group"] {
			id := row.ID
			if _, err = strconv.ParseUint(id, 10, 64); err != nil {
				return ErrIdentity
			}
			file := "relationships/raw/GET_" + g.resource + "_associate_" + g.prefix + id + "_ASSOCIATEOBJID_" + id + "_ASSOCIATEOBJTYPE_" + g.code + "_range_0-10000_200.json"
			var members []resource
			if o.live != nil {
				err = o.association(g.resource, g.code, id, &members)
			} else {
				err = o.huawei(file, &members)
			}
			if err != nil || members == nil {
				return ErrCapture
			}
			if len(members) >= 10000 {
				return ErrCapture
			}
			count := row.HostNumber
			if g.resource == "lun" {
				count = row.LunNumber
			}
			if count != strconv.Itoa(len(members)) {
				return ErrCapture
			}
			ids := []string{}
			for _, m := range members {
				if !byID[g.resource][m.ID] || slices.Contains(ids, m.ID) {
					return ErrIdentity
				}
				ids = append(ids, m.ID)
			}
			slices.Sort(ids)
			c.object(g.kind, id, map[string]string{"label": row.Name}, ids...)
		}
	}
	for _, m := range inventory["mappingview_range_0-100"] {
		if !byID["hostgroup"][m.HostGroupID] || !byID["lungroup"][m.LunGroupID] {
			return ErrIdentity
		}
		c.object("mapping", m.ID, map[string]string{"label": m.Name, "host_group_id": m.HostGroupID, "lun_group_id": m.LunGroupID}, "host_group/"+m.HostGroupID, "lun_group/"+m.LunGroupID)
	}
	return nil
}
func (o ocean) alarms(c *Capture) error {
	var total struct{ Count *int }
	var active []struct {
		EventID, Sequence *int64
		AlarmObjID        string
	}
	if err := o.get("alarm_currentalarm_count", &total); err != nil {
		return err
	}
	if err := o.get("alarm_currentalarm", &active); err != nil {
		return err
	}
	if active == nil || total.Count == nil || *total.Count != len(active) {
		return ErrCapture
	}
	alerts := []domain.EquipmentAlert{}
	seen := map[int64]bool{}
	for _, row := range active {
		if row.EventID == nil || row.Sequence == nil || seen[*row.Sequence] || !validID(row.AlarmObjID) {
			return ErrCapture
		}
		seen[*row.Sequence] = true
		alerts = append(alerts, domain.EquipmentAlert{Code: "oceanstor." + strconv.FormatInt(*row.EventID, 10), Subject: row.AlarmObjID, Level: "warning", Message: "存储活动告警，原始级别待核对"})
	}
	c.Observation.Alerts = &alerts
	c.Counts["active_alarm"] = len(alerts)
	return nil
}
