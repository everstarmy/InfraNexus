package service

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"infranexus/internal/domain"
)

type quickSubmitIssue struct {
	ItemID         uuid.UUID  `json:"item_id"`
	LineID         *uuid.UUID `json:"line_id,omitempty"`
	SerialNumber   string     `json:"serial_number,omitempty"`
	Reason         string     `json:"reason"`
	Message        string     `json:"message"`
	CurrentVersion int64      `json:"current_version,omitempty"`
}

type quickSubmitFeedback struct {
	Receipt *domain.ReceiptResult `json:"receipt,omitempty"`
	Issues  []quickSubmitIssue    `json:"issues"`
}

type quickCandidate struct {
	item *domain.QuickItem
	line *domain.ArrivalLine
}

type quickPlan struct {
	line      *domain.ArrivalLine
	remaining int
	parts     int
	err       error
}

func loadQuickPlan(ctx context.Context, r domain.ReceivingRepositories, item *domain.QuickItem) (*quickPlan, error) {
	line, err := r.ArrivalLines.Get(ctx, item.LineID, false)
	if err != nil {
		return nil, err
	}
	if line.PurchaseBatchID != item.OrderID {
		return nil, assetErr("STATE_CONFLICT", "登记明细不属于当前订单")
	}
	if _, _, err = catalogPublished(ctx, r, line.DeviceModelRevisionID, false); err != nil {
		return nil, err
	}
	components, err := assetAll(ctx, r.ArrivalComponents, "purchase_line_id", line.ID)
	if err != nil {
		return nil, err
	}
	plan := &quickPlan{line: line, remaining: line.PlannedQuantity - line.AcceptedQuantity}
	for _, part := range components {
		if err = componentCompatible(ctx, r, line.DeviceModelRevisionID, part.PartModelRevisionID); err != nil {
			return nil, err
		}
		plan.parts += part.Quantity
	}
	return plan, nil
}

func validateQuickCandidate(ctx context.Context, r domain.ReceivingRepositories, item *domain.QuickItem, selection quickSelection, plans map[uuid.UUID]*quickPlan, locations map[uuid.UUID]error, batchParts int) (*quickPlan, error) {
	switch {
	case item.ReviewItemID != nil:
		return nil, assetErr("QUICK_REVIEW_IN_PROGRESS", "设备已转普通验收，请在对应验收单中处理")
	case item.ReceiptID != nil:
		return nil, assetErr("RECEIPT_ALREADY_COMPLETED", "设备已入库")
	case item.PhotoCount == 0:
		return nil, assetErr("EVIDENCE_REQUIRED", "请补拍并同步至少一张验收照片")
	}
	if err := assetVersion(item.Version, selection.Version); err != nil {
		return nil, err
	}
	plan, checked := plans[item.LineID]
	if !checked {
		loaded, err := loadQuickPlan(ctx, r, item)
		plan = loaded
		if err != nil {
			plan = &quickPlan{err: err}
		}
		plans[item.LineID] = plan
	}
	if plan.err != nil {
		return nil, plan.err
	}
	if plan.remaining < 1 {
		return nil, assetErr("ORDER_QUANTITY_EXCEEDED", "订单明细的剩余可收数量不足")
	}
	if batchParts+plan.parts > 4096 {
		return nil, assetErr("LIMIT_EXCEEDED", "当前批次的组件数量超限")
	}
	locErr, checked := locations[item.LocationID]
	if !checked {
		loc, err := assetLocationView(ctx, r, item.LocationID)
		if err == nil {
			_, err = assetLocation(ctx, r, loc)
		}
		locErr = err
		locations[item.LocationID] = locErr
	}
	if locErr != nil {
		return nil, locErr
	}
	snQuery := assetQ("manufacturer_id", item.ManufacturerID)
	snQuery.Filters = append(snQuery.Filters, domain.AssetFilter{Field: "normalized_sn", Value: item.NormalizedSN})
	snQuery.PageSize = 1
	found, err := r.AssetDevices.List(ctx, snQuery)
	if err != nil {
		return nil, err
	}
	if found.Total > 0 {
		return nil, assetErr("SERIAL_CONFLICT", "相同制造商的该序列号已建档入库")
	}
	return plan, nil
}

func checkQuickSelection(ctx context.Context, r domain.ReceivingRepositories, orderID uuid.UUID, selected []quickSelection) ([]quickCandidate, []quickSubmitIssue, error) {
	eligible := make([]quickCandidate, 0, len(selected))
	issues := make([]quickSubmitIssue, 0)
	seen := make(map[uuid.UUID]bool, len(selected))
	plans := make(map[uuid.UUID]*quickPlan)
	locations := make(map[uuid.UUID]error)
	totalParts := 0
	for _, selection := range selected {
		if selection.ID == uuid.Nil || selection.Version < 1 || seen[selection.ID] {
			return nil, nil, assetErr("VALIDATION_FAILED", "设备选择必须包含有效 ID 和版本，且不能重复")
		}
		seen[selection.ID] = true
		item, err := r.QuickItems.Get(ctx, selection.ID, true)
		if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, nil, err
		}
		if err != nil || item.OrderID != orderID {
			issues = append(issues, quickSubmitIssue{ItemID: selection.ID, Reason: "RESOURCE_NOT_FOUND", Message: "设备已移出当前订单的收货清单"})
			continue
		}
		plan, err := validateQuickCandidate(ctx, r, item, selection, plans, locations, totalParts)
		if err == nil {
			eligible = append(eligible, quickCandidate{item: item, line: plan.line})
			totalParts += plan.parts
			plan.remaining--
			continue
		}
		if errors.Is(err, gorm.ErrRecordNotFound) {
			err = assetErr("RESOURCE_NOT_FOUND", "设备的型号、位置或订单明细已不可用")
		}
		problem, ok := errors.AsType[*domain.ReceivingError](err)
		if !ok {
			return nil, nil, err
		}
		issues = append(issues, quickSubmitIssue{
			ItemID: item.ID, LineID: &item.LineID, SerialNumber: item.SerialNumber,
			Reason: problem.Reason, Message: problem.Message, CurrentVersion: problem.CurrentVersion,
		})
	}
	return eligible, issues, nil
}

func (s *receivingService) submitQuickBatch(ctx context.Context, r domain.ReceivingRepositories, c domain.ReceivingCall, order *domain.ArrivalOrder, selected []quickSelection) (any, error) {
	partial := c.Operation == "quick.submit.batch"
	if err := assetCompany(ctx, r, order.SupplierID, 2); err != nil {
		return nil, err
	}
	eligible, issues, err := checkQuickSelection(ctx, r, order.ID, selected)
	if err != nil {
		return nil, err
	}
	feedback := quickSubmitFeedback{Issues: issues}
	if !partial && len(issues) > 0 {
		fields := make([]domain.ReceiptIssue, 0, len(issues))
		for _, issue := range issues {
			fields = append(fields, domain.ReceiptIssue{ItemID: &issue.ItemID, Field: "items", Reason: issue.Reason, Message: issue.Message})
		}
		return nil, &domain.ReceivingError{Reason: issues[0].Reason, Message: "批次存在待处理设备", CurrentVersion: issues[0].CurrentVersion, Fields: fields}
	}
	if len(eligible) == 0 {
		return feedback, nil
	}
	receipt, err := createReceiptDraft(ctx, r, order.ID, c.ActorID, "快捷收货")
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	componentCount := 0
	quickIDs := make(map[uuid.UUID]uuid.UUID, len(eligible))
	for _, candidate := range eligible {
		item := candidate.item
		review := domain.ReceiptItem{
			ReceiptID: receipt.ID, PurchaseLineID: candidate.line.ID, DeviceModelRevisionID: candidate.line.DeviceModelRevisionID,
			SerialNumber: &item.SerialNumber, NormalizedSN: &item.NormalizedSN, CustodyLocationID: &item.LocationID,
			ConfigurationConfirmed: true, InspectedAt: &now, InspectionResult: "pass",
		}
		if err = createPlannedReceiptItem(ctx, r, &review, &componentCount); err != nil {
			return nil, err
		}
		quickIDs[review.ID] = item.ID
		if err = r.QuickEvidence.Transfer(ctx, item.ID, review.ID, item.PhotoCount); err != nil {
			return nil, err
		}
		item.ReceiptID = &receipt.ID
		item.Version++
		if err = r.QuickItems.Save(ctx, item); err != nil {
			return nil, err
		}
	}
	result, err := s.completeReceipt(ctx, r, c, receipt, order)
	if err != nil {
		if problem, ok := errors.AsType[*domain.ReceivingError](err); ok {
			for i, field := range problem.Fields {
				if field.ItemID != nil {
					problem.Fields[i].ItemID = new(quickIDs[*field.ItemID])
					problem.Fields[i].ComponentID = nil
				}
			}
		}
		return nil, err
	}
	if !partial {
		return result, nil
	}
	completed := result.(domain.ReceiptResult)
	feedback.Receipt = &completed
	return feedback, nil
}
