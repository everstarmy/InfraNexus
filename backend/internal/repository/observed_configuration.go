package repository

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/datatypes"
	"gorm.io/gorm"
	"infranexus/internal/domain"
)

type configs struct{ db *gorm.DB }

func NewConfigHistoryRepository(db *gorm.DB) domain.ConfigHistoryRepository { return &configs{db} }
func (c *configs) Revisions(ctx context.Context, q domain.ConfigHistoryQuery) ([]domain.ConfigRevision, error) {
	rows := []domain.ConfigRevision{}
	query := c.db.WithContext(ctx).Table("mon_observed_config").Where("device_id=?", q.DeviceID)
	if !q.At.IsZero() {
		query = query.Where("observed_at<=?", q.At)
	}
	if q.Before > 0 {
		query = query.Where("version<?", q.Before)
	}
	if q.Version > 0 {
		query = query.Where("version=?", q.Version)
	} else {
		query = query.Omit("snapshot")
	}
	err := query.Order("version DESC").Limit(20).Find(&rows).Error
	return rows, err
}

// Caller owns the device lock and has already advanced the per-capability
// watermark in this transaction. Compare only against the latest revision.
func recordObservedConfiguration(tx *gorm.DB, t domain.PollRecord, o domain.EquipmentObservation) error {
	snapshot, digest, err := domain.NormalizeObservedConfiguration(o)
	if err != nil || digest == "" {
		return err
	}
	var previous domain.ConfigRevision
	res := tx.Table("mon_observed_config").Select("id,version,digest,last_seen_at").Where("device_id=?", t.DeviceID).Order("version DESC").Limit(1).Find(&previous)
	if res.Error != nil {
		return res.Error
	}
	value := datatypes.NewJSONType(snapshot)
	row := domain.ConfigRevision{ID: uuid.New(), DeviceID: t.DeviceID, TaskID: t.ID, Source: o.Source, Version: previous.Version + 1, ObservedAt: o.ObservedAt, LastSeenAt: o.ObservedAt, Digest: digest, Snapshot: &value}
	if res.RowsAffected == 1 {
		if !o.ObservedAt.After(previous.LastSeenAt) {
			return nil
		}
		if previous.Digest == digest {
			return tx.Table("mon_observed_config").Where("id=?", previous.ID).Update("last_seen_at", o.ObservedAt).Error
		}
		row.PreviousID = &previous.ID
	}
	return tx.Table("mon_observed_config").Create(&row).Error
}
