package service

import (
	"context"
	"strings"

	"github.com/google/uuid"
	"infranexus/internal/domain"
)

type receiptBatchFill struct {
	ExpectedVersion int64                 `json:"expected_version"`
	ItemIDs         []uuid.UUID           `json:"item_ids"`
	Location        *domain.AssetLocation `json:"location,omitempty"`
	InspectorName   string                `json:"inspector_name,omitempty"`
	InspectionNote  string                `json:"inspection_note,omitempty"`
}

// The caller holds the order and receipt locks for the entire transaction.
func fillReceiptItems(ctx context.Context, r domain.ReceivingRepositories, rec *domain.Receipt, body []byte) (any, error) {
	in, err := assetDecode[receiptBatchFill](body)
	if err != nil {
		return nil, err
	}
	if err := assetVersion(rec.Version, in.ExpectedVersion); err != nil {
		return nil, err
	}
	if len(in.ItemIDs) < 1 || len(in.ItemIDs) > 50 {
		return nil, assetErr("VALIDATION_FAILED", "请选择 1 至 50 台待验设备")
	}
	inspector, note := strings.TrimSpace(in.InspectorName), strings.TrimSpace(in.InspectionNote)
	if inspector == "" && note == "" && in.Location == nil {
		return nil, assetErr("VALIDATION_FAILED", "请至少填写一项共同信息")
	}
	items, err := receiptItems(ctx, r, rec.ID)
	if err != nil {
		return nil, err
	}
	pending := make(map[uuid.UUID]domain.ReceiptItem)
	for _, item := range items {
		if item.InspectionResult == "pending" {
			pending[item.ID] = item
		}
	}
	location, err := assetLocation(ctx, r, in.Location)
	if err != nil {
		return nil, err
	}
	changed := make([]uuid.UUID, 0, len(in.ItemIDs))
	for _, id := range in.ItemIDs {
		item, ok := pending[id]
		if !ok {
			return nil, assetErr("VALIDATION_FAILED", "请仅选择本单待验设备，且不可重复")
		}
		delete(pending, id)
		updated := false
		if item.CustodyLocationID == nil && location != nil {
			item.CustodyLocationID = location
			updated = true
		}
		if item.InspectorName == "" && inspector != "" {
			item.InspectorName = inspector
			updated = true
		}
		if item.InspectionNote == "" && note != "" {
			item.InspectionNote = note
			updated = true
		}
		if !updated {
			continue
		}
		item.Version++
		if err := r.ReceiptItems.Save(ctx, &item); err != nil {
			return nil, err
		}
		changed = append(changed, id)
	}
	if len(changed) > 0 {
		if err := receiptBump(ctx, r, rec); err != nil {
			return nil, err
		}
	}
	return receiptWriteResult{Items: changed, ReceiptVersion: rec.Version}, nil
}
