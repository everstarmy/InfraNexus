package expansion

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"regexp"
	"strconv"
	"strings"
	"time"

	"infranexus/internal/domain"
)

const systems = "/redfish/v1/Systems"

var memberID = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,128}$`)
var ErrCapture = errors.New("invalid or incomplete capture")

type system struct {
	Path                                                           string `json:"@odata.id"`
	Id, SerialNumber, Manufacturer, Model, PowerState, BiosVersion string
	Status                                                         struct{ Health string }
	MemorySummary                                                  struct{ TotalSystemMemoryGiB *float64 }
	ProcessorSummary                                               struct {
		Count *uint32
		Model string
	}
}

func read(ctx context.Context, root fs.FS, suffix string, to any) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	file, err := root.Open("GET_redfish_v1_Systems" + suffix + "_200.json")
	if err != nil {
		return ErrCapture
	}
	defer file.Close()
	const limit = 2 << 20
	data, err := io.ReadAll(io.LimitReader(file, limit+1))
	if err != nil || len(data) > limit || json.Unmarshal(data, to) != nil {
		return ErrCapture
	}
	return ctx.Err()
}

// ReplaySystem selects one verified system from a single offline GET snapshot.
// Only a summary is returned. This does not attest to component inventory.
func ReplaySystem(ctx context.Context, root fs.FS, serial string, at time.Time) (domain.EquipmentObservation, error) {
	var empty domain.EquipmentObservation
	if !validID(serial) {
		return empty, ErrIdentity
	}
	if at.IsZero() {
		return empty, ErrCapture
	}
	var index struct {
		Path    string `json:"@odata.id"`
		Count   *int   `json:"Members@odata.count"`
		Next    string `json:"Members@odata.nextLink"`
		Members []struct {
			Path string `json:"@odata.id"`
		}
	}
	if err := read(ctx, root, "", &index); err != nil {
		return empty, err
	}
	if index.Path != systems || index.Count == nil || *index.Count != len(index.Members) || index.Next != "" || len(index.Members) > 256 {
		return empty, ErrCapture
	}
	seen := map[string]bool{}
	var match *system
	for _, ref := range index.Members {
		id, ok := strings.CutPrefix(ref.Path, systems+"/")
		if !ok || !memberID.MatchString(id) || id == "." || id == ".." || seen[id] {
			return empty, ErrCapture
		}
		seen[id] = true
		var s system
		if err := read(ctx, root, "_"+id, &s); err != nil {
			return empty, err
		}
		if s.Path != ref.Path || s.Id != id || !validID(s.SerialNumber) {
			return empty, ErrIdentity
		}
		if s.SerialNumber == serial {
			if match != nil {
				return empty, ErrIdentity
			}
			match = &s
		}
	}
	if match == nil {
		return empty, ErrIdentity
	}
	return summarize(match, at)
}
func summarize(match *system, at time.Time) (domain.EquipmentObservation, error) {
	var empty domain.EquipmentObservation
	info := map[string]string{}
	for k, v := range map[string]string{"manufacturer": match.Manufacturer, "model": match.Model, "power_state": match.PowerState, "processor_model": match.ProcessorSummary.Model} {
		if v != "" {
			info[k] = v
		}
	}
	if n := match.ProcessorSummary.Count; n != nil {
		info["processor_count"] = strconv.FormatUint(uint64(*n), 10)
	}
	if n := match.MemorySummary.TotalSystemMemoryGiB; n != nil {
		if *n < 0 {
			return empty, ErrCapture
		}
		info["memory_gib"] = strconv.FormatFloat(*n, 'f', -1, 64)
	}
	health := map[string]string{"OK": "healthy", "Warning": "degraded", "Critical": "critical"}[match.Status.Health]
	if health == "" {
		health = "unknown"
	}
	return domain.EquipmentObservation{ObservedAt: at, Source: "Redfish", Health: health, Firmware: match.BiosVersion, SystemInfo: info}, nil
}
