package expansion

import (
	"errors"
	"fmt"
	"io/fs"
	"regexp"
	"strings"
	"time"
)

// A syntactically valid truncated array is not an authoritative inventory.
func (a archive) checkCounts(file string, expected map[string]int) error {
	// Only an export has a companion schema. HTTPS uses in-band counts
	// where available and verifies resource references in the adapter.
	if a.live != nil {
		return nil
	}
	var schema struct {
		Fields map[string]struct{ Count *int }
	}
	if err := a.decode(file, &schema); err != nil {
		return err
	}
	for key, n := range expected {
		count := schema.Fields[key].Count
		if count == nil || *count != n {
			return ErrCapture
		}
	}
	return nil
}

func (o ocean) checkRelations(inventory map[string][]resource) error {
	for _, kind := range []string{"host", "hostgroup", "lun", "lungroup", "mappingview_range_0-100", "storagepool"} {
		var rows []resource
		name := strings.TrimSuffix(kind, "_range_0-100")
		if err := o.huawei("relationships/raw/GET_"+name+"_range_0-10000_200.json", &rows); err != nil {
			return err
		}
		wanted := map[string]resource{}
		for _, row := range inventory[kind] {
			wanted[row.ID] = row
		}
		for _, row := range rows {
			prior, ok := wanted[row.ID]
			if !ok || prior.WWN != row.WWN || prior.HostGroupID != row.HostGroupID || prior.LunGroupID != row.LunGroupID || prior.Name != row.Name {
				return ErrIdentity
			}
			delete(wanted, row.ID)
		}
		if len(wanted) != 0 {
			return ErrCapture
		}
	}
	return nil
}

type HistorySummary struct {
	At            time.Time
	Events, Pages int
	ByLevel       map[int]int
}

// Historical pages are a different snapshot. Never feed them into active-list
// reconciliation or notification delivery, even if the raw status looks active.
func (o ocean) history(serial string) (*HistorySummary, error) {
	const base = "alarm-history/"
	if _, err := fs.Stat(o.root, "alarm-history"); errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	var meta struct {
		ID string `json:"device_id"`
	}
	if err := o.decode(base+"device.json", &meta); err != nil {
		return nil, err
	}
	if meta.ID != serial {
		return nil, ErrIdentity
	}
	at, err := o.timestamp(base + "device.json")
	if err != nil {
		return nil, err
	}
	out := HistorySummary{At: at, ByLevel: map[int]int{}}
	var before, after struct{ Count *int }
	if err = o.huawei(base+"raw/historyalarm_count_200.json", &before); err != nil {
		return nil, err
	}
	if err = o.huawei(base+"raw/historyalarm_count_after_200.json", &after); err != nil {
		return nil, err
	}
	if before.Count == nil || after.Count == nil || *before.Count != *after.Count || *before.Count < 0 || *before.Count > 1000000 {
		return nil, ErrCapture
	}
	seen := map[int64]bool{}
	for offset := 0; offset < *before.Count; offset += 250 {
		var rows []struct {
			Sequence, EventID, StartTime *int64
			Level                        *int
		}
		if err = o.huawei(fmt.Sprintf(base+"raw/historyalarm_page_%06d_200.json", offset), &rows); err != nil {
			return nil, err
		}
		if len(rows) != min(250, *before.Count-offset) {
			return nil, ErrCapture
		}
		for _, row := range rows {
			if row.Sequence == nil || row.EventID == nil || row.StartTime == nil || row.Level == nil || seen[*row.Sequence] {
				return nil, ErrCapture
			}
			seen[*row.Sequence] = true
			out.ByLevel[*row.Level]++
			out.Events++
		}
		out.Pages++
	}
	return &out, nil
}

// Indicator IDs and timestamps belong to the performance export. Do not
// reinterpret the numbers as IOPS or latency until the units are verified.
type RawIndicator struct {
	ResourceType, ResourceID string
	Indicator                int
	At                       time.Time
	Value                    float64
}

var performanceFile = regexp.MustCompile(`^performance_data_(t[0-9]+)_batch[0-9]+_200\.json$`)

func (o ocean) performance(serial string, inventory map[string][]resource) ([]RawIndicator, error) {
	const prefix = "performance/raw/"
	files, err := fs.ReadDir(o.root, "performance/raw")
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, ErrCapture
	}
	var system arrayInfo
	if err = o.huawei(prefix+"discover_system_200.json", &system); err != nil {
		return nil, err
	}
	if system.ID != serial {
		return nil, ErrIdentity
	}
	// Cross-check the independently collected controller set, regardless of order.
	var controllers []resource
	if err = o.huawei(prefix+"discover_controller_200.json", &controllers); err != nil {
		return nil, err
	}
	approved := map[string]resource{}
	for _, row := range inventory["controller"] {
		approved[row.ID] = row
	}
	for _, row := range controllers {
		prior, ok := approved[row.ID]
		if !ok || prior.Sn != row.Sn || prior.Location != row.Location {
			return nil, ErrIdentity
		}
		delete(approved, row.ID)
	}
	if len(approved) != 0 {
		return nil, ErrIdentity
	}
	var result []RawIndicator
	seen := map[[2]string]bool{}
	for _, f := range files {
		m := performanceFile.FindStringSubmatch(f.Name())
		if m == nil {
			continue
		}
		var rows []struct {
			ID         string `json:"object_id"`
			Indicators []int
			Values     []*float64 `json:"indicator_values"`
			Timestamp  int64
		}
		if err = o.huawei(prefix+f.Name(), &rows); err != nil {
			return nil, err
		}
		for _, row := range rows {
			key := [2]string{m[1], row.ID}
			if !validID(row.ID) || seen[key] || row.Timestamp <= 0 || len(row.Indicators) != len(row.Values) || len(row.Values) == 0 {
				return nil, ErrCapture
			}
			seen[key] = true
			ids := map[int]bool{}
			for i, id := range row.Indicators {
				if ids[id] || id < 0 || row.Values[i] == nil {
					return nil, ErrCapture
				}
				ids[id] = true
				result = append(result, RawIndicator{m[1], row.ID, id, time.Unix(row.Timestamp, 0).UTC(), *row.Values[i]})
			}
		}
	}
	return result, nil
}
