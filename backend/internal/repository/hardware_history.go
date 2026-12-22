package repository

import (
	"cmp"
	"context"
	"slices"
	"time"

	"github.com/google/uuid"
	"gorm.io/datatypes"
	"gorm.io/gorm"
	apperr "infranexus/internal/core/errors"
	"infranexus/internal/core/requestmeta"
	"infranexus/internal/domain"
)

const hardwareTable = "mon_hardware_history"

// Same device lock, health watermark and transaction as the poll terminal state.
func recordHardware(tx *gorm.DB, t domain.PollRecord, o domain.EquipmentObservation, parts []domain.ObservedPart) error {
	if !domain.ValidHardware(parts) && !domain.ValidExpansionHardware(o.Source, parts) {
		return nil
	}
	parts = slices.Clone(parts)
	slices.SortFunc(parts, func(a, b domain.ObservedPart) int {
		return cmp.Or(cmp.Compare(a.Kind, b.Kind), cmp.Compare(a.Slot, b.Slot))
	})
	var last domain.HardwareEvidence
	res := tx.Table(hardwareTable).Where("device_id=?", t.DeviceID).Order("version desc").Limit(1).Find(&last)
	if res.Error != nil {
		return res.Error
	}
	if !o.ObservedAt.After(last.LastSeenAt) {
		return nil
	}
	if slices.Equal(last.Parts.Data(), parts) {
		return tx.Table(hardwareTable).Where("id=?", last.ID).Update("last_seen_at", o.ObservedAt).Error
	}
	row := domain.HardwareEvidence{ID: uuid.New(), DeviceID: t.DeviceID, TaskID: t.ID, Version: last.Version + 1, Source: o.Source, ObservedAt: o.ObservedAt, LastSeenAt: o.ObservedAt, Parts: datatypes.NewJSONType(parts)}
	return tx.Table(hardwareTable).Omit("Note").Create(&row).Error
}

type hardware struct{ db *gorm.DB }

func NewHardwareHistoryRepository(db *gorm.DB) domain.HardwareHistoryRepository { return &hardware{db} }

func (h *hardware) History(ctx context.Context, id uuid.UUID, at time.Time, version int64) (domain.HardwareHistory, error) {
	out := domain.HardwareHistory{Purchased: []domain.LedgerPart{}, Accepted: []domain.LedgerPart{}, Allocations: []domain.LedgerPart{}, Observations: []domain.HardwareEvidence{}}
	err := h.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY").Error; err != nil {
			return err
		}
		var header struct {
			Purchase, DeviceModel string
			AcceptedAt            *time.Time
		}
		res := tx.Raw(`SELECT b.number purchase,v.name device_model,bl.accepted_at FROM ast_device d
 JOIN ast_receipt_item i ON i.id=d.source_receipt_item_id
 JOIN ast_purchase_line l ON l.id=i.purchase_line_id
 JOIN ast_device_model_revision v ON v.id=l.device_model_revision_id
 JOIN ast_purchase_batch b ON b.id=l.purchase_batch_id
 LEFT JOIN ast_receipt_baseline bl ON bl.device_id=d.id WHERE d.id=?`, id).Scan(&header)
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected == 0 {
			return apperr.ErrParamInvalid.WithMessage("未找到设备采购来源")
		}
		out.Purchase, out.DeviceModel, out.AcceptedAt = header.Purchase, header.DeviceModel, header.AcceptedAt
		if err := tx.Raw(`SELECT c.id,v.spec,c.quantity,c.required,m.name model,m.kind,v.id revision_id,c.created_at recorded_at
 FROM ast_device d JOIN ast_receipt_item i ON i.id=d.source_receipt_item_id
 JOIN ast_purchase_line_component c ON c.purchase_line_id=i.purchase_line_id
 JOIN part_model_revision v ON v.id=c.part_model_revision_id JOIN part_model m ON m.id=v.model_id
 WHERE d.id=? ORDER BY m.kind,c.id`, id).Scan(&out.Purchased).Error; err != nil {
			return err
		}
		if err := tx.Raw(`SELECT i.part_item_id id,i.snapshot->'spec' spec,i.snapshot->>'name' model,m.kind,v.id revision_id,i.serial_number_at_receipt serial,
 i.original_slot_key slot,i.original_placement placement,1 quantity,b.accepted_at recorded_at
 FROM ast_receipt_baseline b JOIN ast_receipt_baseline_item i ON i.baseline_id=b.id
 JOIN part_model_revision v ON v.id=i.part_model_revision_id JOIN part_model m ON m.id=v.model_id
 WHERE b.device_id=? ORDER BY m.kind,i.part_item_id`, id).Scan(&out.Accepted).Error; err != nil {
			return err
		}
		if err := tx.Raw(`SELECT a.part_item_id id,v.spec,st.number start_order,et.number end_order,m.name model,m.kind,v.id revision_id,p.serial_number serial,a.slot_key slot,
 1 quantity,a.recorded_at,a.ended_recorded_at ended_at,a.start_action_id,a.end_action_id
 FROM part_slot_allocation a JOIN part_item p ON p.id=a.part_item_id
 JOIN part_model_revision v ON v.id=p.part_model_revision_id JOIN part_model m ON m.id=v.model_id
 LEFT JOIN ast_asset_action sa ON sa.id=a.start_action_id AND sa.kind='device_configuration_change'
 LEFT JOIN ast_ticket st ON st.id=(sa.after->>'order_id')::uuid AND st.state='completed'
 LEFT JOIN ast_asset_action ea ON ea.id=a.end_action_id AND ea.kind='device_configuration_change'
 LEFT JOIN ast_ticket et ON et.id=(ea.after->>'order_id')::uuid AND et.state='completed'
 WHERE a.device_id=? ORDER BY a.recorded_at,a.id`, id).Scan(&out.Allocations).Error; err != nil {
			return err
		}
		q := tx.Table(hardwareTable).Where("device_id=?", id)
		if !at.IsZero() {
			q = q.Where("observed_at<=?", at)
		}
		if version > 0 {
			q = q.Where("version=?", version)
		}
		return q.Order("version desc").Limit(21).Find(&out.Observations).Error
	})
	return out, err
}

func (h *hardware) Review(ctx context.Context, id, actor uuid.UUID, r domain.HardwareReview) error {
	q := h.db.WithContext(ctx).Table(hardwareTable).Where("id=? AND device_id=? AND reviewed_at IS NULL", r.EvidenceID, id)
	if r.ActionID != nil {
		q = q.Where(`EXISTS(SELECT 1 FROM ast_asset_action a JOIN ast_ticket t ON t.id::text=a.after->>'order_id'
 WHERE a.id=? AND a.resource_id=? AND a.kind='device_configuration_change' AND t.state=?
 AND EXISTS(SELECT 1 FROM part_slot_allocation x WHERE x.device_id=a.resource_id AND (x.start_action_id=a.id OR x.end_action_id=a.id)))`, *r.ActionID, id, domain.MountCompleted)
	}
	res := q.Updates(map[string]any{"reviewer": actor, "reviewed_at": time.Now().UTC(), "request_id": requestmeta.RequestID(ctx), "note": r.Note, "action_id": r.ActionID})
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected != 1 {
		return apperr.ErrResourceConflict.WithMessage("记录已核查或未找到本设备已完成的装拆工单")
	}
	return nil
}
