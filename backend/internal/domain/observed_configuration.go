package domain

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/datatypes"
)

type BusinessConfig struct {
	Firmware string          `json:"firmware"`
	Objects  []LogicalObject `json:"objects"`
}
type ConfigRevision struct {
	ID         uuid.UUID                           `json:"id"`
	DeviceID   uuid.UUID                           `json:"device_id"`
	Version    int64                               `json:"version"`
	PreviousID *uuid.UUID                          `json:"previous_id"`
	TaskID     uuid.UUID                           `json:"task_id"`
	ObservedAt time.Time                           `json:"observed_at"`
	LastSeenAt time.Time                           `json:"last_seen_at"`
	Source     string                              `json:"source"`
	Digest     string                              `json:"-"`
	Snapshot   *datatypes.JSONType[BusinessConfig] `gorm:"type:jsonb" json:"snapshot,omitempty"`
}
type ConfigHistoryQuery struct {
	DeviceID        uuid.UUID
	At              time.Time
	Before, Version int64
}
type ConfigHistoryRepository interface {
	Revisions(context.Context, ConfigHistoryQuery) ([]ConfigRevision, error)
}
type ConfigHistoryService interface {
	Revisions(context.Context, ConfigHistoryQuery) ([]ConfigRevision, error)
}

// The version boundary deliberately excludes live name-server sessions,
// negotiated speed, port link state, task timestamps and counters.
func NormalizeObservedConfiguration(obs EquipmentObservation) (BusinessConfig, string, error) {
	cfg := BusinessConfig{Firmware: obs.Firmware, Objects: []LogicalObject{}}
	if obs.LogicalConfig == nil || obs.Firmware == "" {
		return cfg, "", nil
	}
	for _, o := range *obs.LogicalConfig {
		if o.Kind == "endpoint" {
			continue
		}
		attrs := map[string]string{}
		for k, v := range o.Attributes {
			switch k {
			case "label", "capacity_bytes", "raid_level", "wwn", "pool_id", "module_id", "location", "host_group_id", "lun_group_id", "domain", "wwpn", "trunk-port-enabled", "index", "default-index", "zone-type", "pod-license-status", "pod-license-state":
				attrs[k] = v
			case "principal":
				p := strings.Split(v, ";")
				slices.Sort(p)
				attrs[k] = strings.Join(p, ";")
			}
		}
		o.Attributes = attrs
		o.Members = append([]string{}, o.Members...)
		slices.Sort(o.Members)
		cfg.Objects = append(cfg.Objects, o)
	}
	fid := func(o LogicalObject) int {
		if o.FID == nil {
			return 0
		}
		return *o.FID
	}
	slices.SortFunc(cfg.Objects, func(x, y LogicalObject) int {
		return cmp.Or(cmp.Compare(x.Context, y.Context), cmp.Compare(fid(x), fid(y)), cmp.Compare(x.Kind, y.Kind), cmp.Compare(x.Name, y.Name))
	})
	raw, err := json.Marshal(cfg)
	if err != nil {
		return cfg, "", err
	}
	sum := sha256.Sum256(raw)
	return cfg, hex.EncodeToString(sum[:]), nil
}
