package service

import (
	"context"
	"fmt"
	"strings"

	"github.com/google/uuid"

	"infranexus/internal/domain"
)

type quickReviewInput struct {
	ExpectedVersion int64  `json:"expected_version"`
	Reason          string `json:"reason"`
}

type quickReviewResult struct {
	QuickItemID   uuid.UUID `json:"quick_item_id"`
	ReceiptID     uuid.UUID `json:"receipt_id"`
	ReceiptItemID uuid.UUID `json:"receipt_item_id"`
}

func transferQuickItem(ctx context.Context, r domain.ReceivingRepositories, c domain.ReceivingCall, orderID uuid.UUID) (quickReviewResult, error) {
	var result quickReviewResult
	in, err := assetDecode[quickReviewInput](c.Body)
	if err != nil {
		return result, err
	}
	reason := strings.TrimSpace(in.Reason)
	if err = assetText(reason, 1024, true); err != nil {
		return result, err
	}
	item, err := r.QuickItems.Get(ctx, c.ItemID, true)
	if err != nil {
		return result, err
	}
	if item.OrderID != orderID {
		return result, assetErr("RESOURCE_NOT_FOUND", "收货记录不在当前订单")
	}
	if item.ReceiptID != nil {
		return result, assetErr("STATE_CONFLICT", "设备已进入普通验收或已入库")
	}
	if err = assetVersion(item.Version, in.ExpectedVersion); err != nil {
		return result, err
	}
	line, err := r.ArrivalLines.Get(ctx, item.LineID, false)
	if err != nil {
		return result, err
	}
	if line.PurchaseBatchID != orderID {
		return result, assetErr("STATE_CONFLICT", "登记明细不属于当前订单")
	}
	draft, err := createReceiptDraft(ctx, r, orderID, c.ActorID, reason)
	if err != nil {
		return result, err
	}
	review := domain.ReceiptItem{
		ReceiptID: draft.ID, PurchaseLineID: line.ID, DeviceModelRevisionID: line.DeviceModelRevisionID,
		SerialNumber: &item.SerialNumber, NormalizedSN: &item.NormalizedSN,
		CustodyLocationID: &item.LocationID, InspectionResult: "pending",
	}
	count := 0
	if err = createPlannedReceiptItem(ctx, r, &review, &count); err != nil {
		return result, err
	}
	// The quick evidence remains available if the draft is canceled or the item removed.
	if err = r.QuickEvidence.CopyForReview(ctx, item.ID, review.ID, item.PhotoCount); err != nil {
		return result, err
	}
	item.ReceiptID = &draft.ID
	item.ReviewItemID = &review.ID
	item.Version++
	result = quickReviewResult{QuickItemID: item.ID, ReceiptID: draft.ID, ReceiptItemID: review.ID}
	return result, r.QuickItems.Save(ctx, item)
}

func quickReviewQuery(receiptID uuid.UUID) domain.AssetQuery {
	query := assetQ("receipt_id", receiptID)
	query.Filters = append(query.Filters, domain.AssetFilter{Field: "quick_state", Value: "review"})
	return query
}

func returnQuickReviews(ctx context.Context, r domain.ReceivingRepositories, query domain.AssetQuery) error {
	query.Lock = true
	rows, err := r.QuickItems.List(ctx, query)
	if err != nil {
		return err
	}
	for _, item := range rows.Items {
		item.ReceiptID = nil
		item.ReviewItemID = nil
		item.Version++
		if err = r.QuickItems.Save(ctx, &item); err != nil {
			return err
		}
	}
	return nil
}

func completeQuickReviews(ctx context.Context, r domain.ReceivingRepositories, receiptID uuid.UUID, items []domain.ReceiptItem) error {
	query := quickReviewQuery(receiptID)
	query.Lock = true
	rows, err := r.QuickItems.List(ctx, query)
	if err != nil || len(rows.Items) == 0 {
		return err
	}
	reviewed := make(map[uuid.UUID]domain.ReceiptItem, len(items))
	for _, item := range items {
		reviewed[item.ID] = item
	}
	for _, item := range rows.Items {
		final, found := reviewed[*item.ReviewItemID]
		if !found {
			return fmt.Errorf("quick review does not belong to receipt")
		}
		// The completed receipt retains rejected evidence and releases the SN for a future delivery.
		if final.InspectionResult != "pass" {
			if err = r.QuickItems.Delete(ctx, item.ID); err != nil {
				return err
			}
			continue
		}
		photos, err := r.AssetAttachments.List(ctx, assetQ("receipt_item_id", final.ID))
		if err != nil {
			return err
		}
		if err = r.QuickEvidence.Clear(ctx, item.ID); err != nil {
			return err
		}
		item.ReviewItemID = nil
		item.PhotoCount = int(photos.Total)
		item.SerialNumber = *final.SerialNumber
		item.NormalizedSN = *final.NormalizedSN
		item.LocationID = *final.CustodyLocationID
		item.Version++
		if err = r.QuickItems.Save(ctx, &item); err != nil {
			return err
		}
	}
	return nil
}
