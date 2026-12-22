package repository

import (
	"context"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/datatypes"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"infranexus/internal/domain"
)

type fosEvent struct {
	ID, DeviceID, TaskID    uuid.UUID
	ObservedAt              time.Time
	FID                     int `gorm:"column:fid"`
	Sequence                int64
	Code, Severity, Message string
}

func storePollSample(ctx context.Context, tx *gorm.DB, t domain.PollRecord, r domain.PollResult) (bool, error) {
	at := r.ObservedAt
	if r.Observation != nil {
		at = r.Observation.ObservedAt
	}
	res := tx.Exec(`INSERT INTO mon_sample(id,device_id,capability,task_id,observed_at)
 VALUES(?,?,?,?,?) ON CONFLICT(device_id,capability) DO UPDATE SET task_id=excluded.task_id,observed_at=excluded.observed_at
 WHERE mon_sample.observed_at<excluded.observed_at`, uuid.New(), t.DeviceID, t.Capability, t.ID, at)
	if res.Error != nil || res.RowsAffected != 1 && !(t.Backfill && t.Capability == domain.Alerts && r.Events != nil) {
		return false, res.Error
	}
	if t.Capability == domain.Alerts && r.Events != nil {
		rows := make([]fosEvent, 0, len(r.Events))
		for _, entry := range r.Events {
			rows = append(rows, fosEvent{uuid.New(), t.DeviceID, t.ID, entry.Time, entry.FID, entry.Sequence, entry.Code, entry.Severity, entry.Message})
		}
		if len(rows) == 0 {
			return true, nil
		}
		return true, tx.Table("mon_fos_event").Clauses(clause.OnConflict{DoNothing: true}).CreateInBatches(&rows, 200).Error
	}
	if r.Observation == nil {
		return true, nil
	}
	old, err := (&deviceLedgerRepository{tx}).Observation(ctx, t.DeviceID)
	if err != nil {
		return false, err
	}
	if old == nil {
		old = &domain.EquipmentObservation{Health: "unknown"}
	}
	if old.SampleTimes == nil && old.ObservedAt.After(at) {
		return false, nil
	}
	if t.Capability == domain.Configuration && r.CompleteConfiguration {
		if err := recordObservedConfiguration(tx, t, *r.Observation); err != nil {
			return false, err
		}
	}
	if t.Capability == domain.Health && r.Hardware != nil {
		if err := recordHardware(tx, t, *r.Observation, *r.Hardware); err != nil {
			return false, err
		}
	}
	if t.Capability == domain.Health || t.Capability == domain.Alerts {
		if err := healthIncidents(tx, t, r); err != nil {
			return false, err
		}
	}
	sample := *r.Observation
	if t.Capability == domain.Configuration && !r.CompleteConfiguration {
		sample.LogicalConfig = nil
	}
	if (t.Capability == domain.Health || t.Capability == domain.Alerts) && r.CompleteAlerts && sample.Alerts != nil {
		old.Alerts = sample.Alerts
	}
	mergeSample(old, sample, t.Capability)
	res = tx.Exec(`INSERT INTO ast_equipment_observation(device_id,observed_at,snapshot) VALUES(?,?,?)
 ON CONFLICT(device_id) DO UPDATE SET observed_at=excluded.observed_at,snapshot=excluded.snapshot
 WHERE ast_equipment_observation.observed_at<=excluded.observed_at`, t.DeviceID, old.ObservedAt, datatypes.NewJSONType(*old))
	return res.RowsAffected == 1, res.Error
}

// Each capability owns only its fields. A partial refresh never replaces
// another capability's snapshot or clears the active alert list.
func mergeSample(dst *domain.EquipmentObservation, src domain.EquipmentObservation, c domain.Capability) {
	if dst.SampleTimes == nil {
		dst.SampleTimes = map[domain.Capability]time.Time{}
	}
	dst.SampleTimes[c] = src.ObservedAt
	if !src.ObservedAt.Before(dst.ObservedAt) {
		dst.ObservedAt = src.ObservedAt
		dst.Source = src.Source
		if src.Firmware != "" {
			dst.Firmware = src.Firmware
		}
	}
	if dst.SystemInfo == nil {
		dst.SystemInfo = map[string]string{}
	}
	switch c {
	case domain.Configuration:
		if src.LogicalConfig != nil {
			if src.Source == "huawei.oceanstor" || src.Source == "h3c.redfish" {
				dst.SystemInfo = map[string]string{}
			}
			for k := range dst.SystemInfo {
				if strings.HasPrefix(k, "blade.") {
					delete(dst.SystemInfo, k)
				}
			}
			dst.LogicalConfig = src.LogicalConfig
		}
	case domain.Health:
		dst.Health = src.Health
		for k := range dst.SystemInfo {
			if k == "fan" || k == "power-supply" || strings.HasPrefix(k, "fan.") || strings.HasPrefix(k, "power-supply.") {
				delete(dst.SystemInfo, k)
			}
		}
	case domain.Performance:
		dst.Metrics = src.Metrics
	}
	for k, v := range src.SystemInfo {
		if c == domain.Configuration || c == domain.Health && k != "model" || c == domain.Performance && k == "optical_media" || dst.SystemInfo[k] == "" {
			dst.SystemInfo[k] = v
		}
	}
}
