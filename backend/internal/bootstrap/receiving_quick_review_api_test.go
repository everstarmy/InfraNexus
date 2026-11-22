package bootstrap

import (
	json "encoding/json/v2"
	"strconv"
	"testing"
	"time"

	"github.com/google/uuid"

	"infranexus/internal/core/response"
	"infranexus/internal/domain"
)

type quickBatchResponse struct {
	Receipt *domain.ReceiptResult `json:"receipt"`
	Issues  []struct {
		ItemID         uuid.UUID `json:"item_id"`
		LineID         uuid.UUID `json:"line_id"`
		SerialNumber   string    `json:"serial_number"`
		Reason         string    `json:"reason"`
		CurrentVersion int64     `json:"current_version"`
	} `json:"issues"`
}

type quickTransferResponse struct {
	QuickItemID   uuid.UUID `json:"quick_item_id"`
	ReceiptID     uuid.UUID `json:"receipt_id"`
	ReceiptItemID uuid.UUID `json:"receipt_item_id"`
}

func (f receivingFixture) scanQuick(t *testing.T, path, sn string) domain.QuickItem {
	t.Helper()
	return receivingOK[domain.QuickItem](t, f.app, "POST", path+"/scans", f.token, map[string]any{
		"serial_number": sn, "line_id": f.line.ID, "location": map[string]any{"warehouse_id": f.warehouse.ID},
	})
}

func (f receivingFixture) photoQuick(t *testing.T, path string, item domain.QuickItem) domain.QuickItem {
	t.Helper()
	var out response.Envelope[domain.QuickItem]
	raw := f.uploadPhoto(t, path+"/items/"+item.ID.String()+"/photos", item.Version)
	if err := json.Unmarshal(raw, &out); err != nil || out.Data.PhotoCount != item.PhotoCount+1 {
		t.Fatalf("quick photo result: %v %s", err, raw)
	}
	return out.Data
}

func selectQuick(items ...domain.QuickItem) map[string]any {
	selected := make([]map[string]any, 0, len(items))
	for _, item := range items {
		selected = append(selected, map[string]any{"id": item.ID, "version": item.Version})
	}
	return map[string]any{"items": selected}
}

func TestQuickPartialSubmissionKeepsDeviceIssues(t *testing.T) {
	f := newReceivingFixture(t, 3)
	path := "/receiving-jobs/" + f.order.ID.String()
	valid := f.photoQuick(t, path, f.scanQuick(t, path, "BATCH-001"))
	missing := f.scanQuick(t, path, "BATCH-002")
	stale := f.scanQuick(t, path, "BATCH-003")
	updated := f.photoQuick(t, path, stale)
	extra := f.photoQuick(t, path, f.scanQuick(t, path, "BATCH-004"))
	key := uuid.NewString()
	var receiptID uuid.UUID
	for range 2 {
		res := receivingRequest(t, f.app, "POST", path+"/submit-batch", f.token, key, selectQuick(valid, missing, stale))
		expectCode(t, res, 200, response.CodeSuccess)
		batch := decode[quickBatchResponse](t, res.Data)
		if batch.Receipt == nil || batch.Receipt.AcceptedDeviceCount != 1 || batch.Receipt.CreatedPartCount != 16 {
			t.Fatalf("unexpected partial result: %+v", batch.Receipt)
		}
		if receiptID != uuid.Nil && batch.Receipt.ReceiptID != receiptID {
			t.Fatal("replaying the same key created a different receipt")
		}
		receiptID = batch.Receipt.ReceiptID
		issues := batch.Issues
		if len(issues) != 2 || issues[0].ItemID != missing.ID || issues[0].SerialNumber != missing.SerialNumber || issues[0].Reason != "EVIDENCE_REQUIRED" || issues[0].LineID != f.line.ID ||
			issues[1].ItemID != stale.ID || issues[1].SerialNumber != stale.SerialNumber || issues[1].Reason != "VERSION_CONFLICT" || issues[1].CurrentVersion != updated.Version {
			t.Fatalf("incomplete per-device feedback: %+v", issues)
		}
	}
	missingPage := receivingOK[response.PageData[domain.QuickItem]](t, f.app, "GET", path+"/items?state=missing_photo&line_id="+f.line.ID.String(), f.token, nil)
	if missingPage.Total != 1 || missingPage.Items[0].ID != missing.ID {
		t.Fatalf("unexpected missing-photo page: %+v", missingPage)
	}
	snapshot := receivingOK[response.PageData[domain.QuickItem]](t, f.app, "GET", path+"/items?state=ready&item_ids="+valid.ID.String()+","+updated.ID.String(), f.token, nil)
	if snapshot.Total != 1 || snapshot.Items[0].ID != updated.ID {
		t.Fatalf("retry snapshot included a device outside the filter: %+v", snapshot)
	}
	missing = f.photoQuick(t, path, missing)
	batch := receivingOK[quickBatchResponse](t, f.app, "POST", path+"/submit-batch", f.token, selectQuick(missing, updated, extra))
	if batch.Receipt == nil || batch.Receipt.AcceptedDeviceCount != 2 || len(batch.Issues) != 1 || batch.Issues[0].ItemID != extra.ID || batch.Issues[0].Reason != "ORDER_QUANTITY_EXCEEDED" {
		t.Fatalf("unexpected batch after retry: %+v", batch)
	}
	after := receivingOK[quickBatchResponse](t, f.app, "POST", path+"/submit-batch", f.token, selectQuick(extra))
	if after.Receipt != nil || len(after.Issues) != 1 || after.Issues[0].SerialNumber != extra.SerialNumber || after.Issues[0].Reason != "ORDER_QUANTITY_EXCEEDED" {
		t.Fatalf("completed order lost per-device feedback: %+v", after)
	}
	var count int64
	if err := f.container.DB.Model(&domain.AssetDevice{}).Count(&count).Error; err != nil || count != 3 {
		t.Fatalf("expected exactly three received devices, count=%d, err=%v", count, err)
	}
}

func TestQuickTransferReturnsDraftEvidence(t *testing.T) {
	f := newReceivingFixture(t, 1)
	path := "/receiving-jobs/" + f.order.ID.String()
	exception := f.photoQuick(t, path, f.scanQuick(t, path, "QUICK-DAMAGED"))
	valid := f.photoQuick(t, path, f.scanQuick(t, path, "QUICK-VALID"))
	lookup := func(state string) response.PageData[domain.QuickItem] {
		t.Helper()
		return receivingOK[response.PageData[domain.QuickItem]](t, f.app, "GET", path+"/items?state="+state+"&item_ids="+exception.ID.String(), f.token, nil)
	}
	transfer := func(item domain.QuickItem, key string) quickTransferResponse {
		t.Helper()
		res := receivingRequest(t, f.app, "POST", path+"/items/"+item.ID.String()+"/transfer", f.token, key, map[string]any{"expected_version": item.Version, "reason": "机箱外观破损"})
		expectCode(t, res, 200, response.CodeSuccess)
		return decode[quickTransferResponse](t, res.Data)
	}
	key := uuid.NewString()
	draft := transfer(exception, key)
	if draft.QuickItemID != exception.ID || draft.ReceiptID == uuid.Nil || draft.ReceiptItemID == uuid.Nil || transfer(exception, key) != draft {
		t.Fatalf("invalid or non-idempotent transfer: %+v", draft)
	}
	receiptPath := "/receipts/" + draft.ReceiptID.String()
	itemPath := receiptPath + "/items/" + draft.ReceiptItemID.String()
	item := receivingOK[struct {
		domain.ReceiptItem
		ReceiptVersion int64                `json:"receipt_version"`
		Location       domain.AssetLocation `json:"location"`
	}](t, f.app, "GET", itemPath, f.token, nil)
	if item.SerialNumber == nil || *item.SerialNumber != exception.SerialNumber || item.PurchaseLineID != f.line.ID || item.Location.WarehouseID != f.warehouse.ID || item.InspectionResult != "pending" {
		t.Fatalf("transfer lost registration details: %+v", item)
	}
	photos := receivingOK[response.PageData[domain.AssetAttachment]](t, f.app, "GET", itemPath+"/photos", f.token, nil)
	if photos.Total != 1 || photos.Items[0].DetectedMIME != "image/png" || photos.Items[0].SizeBytes == 0 {
		t.Fatalf("transfer lost the uploaded photo: %+v", photos)
	}
	rows := lookup("review")
	if rows.Total != 1 || rows.Items[0].ReviewItemID == nil || *rows.Items[0].ReviewItemID != draft.ReceiptItemID {
		t.Fatalf("review link missing: %+v", rows)
	}
	batch := receivingOK[quickBatchResponse](t, f.app, "POST", path+"/submit-batch", f.token, selectQuick(rows.Items[0]))
	if batch.Receipt != nil || len(batch.Issues) != 1 || batch.Issues[0].Reason != "QUICK_REVIEW_IN_PROGRESS" {
		t.Fatalf("device under review was eligible for quick receipt: %+v", batch)
	}
	receivingOK[domain.Receipt](t, f.app, "POST", receiptPath+"/cancel", f.token, map[string]any{"expected_version": item.ReceiptVersion, "reason": "重新核对实物"})
	returned := lookup("ready")
	if returned.Total != 1 || returned.Items[0].ReceiptID != nil || returned.Items[0].PhotoCount != 1 || returned.Items[0].Version <= rows.Items[0].Version {
		t.Fatalf("canceling the draft failed to restore the quick item: %+v", returned)
	}
	draft = transfer(returned.Items[0], uuid.NewString())
	receiptPath = "/receipts/" + draft.ReceiptID.String()
	newDraft := receivingOK[domain.Receipt](t, f.app, "GET", receiptPath, f.token, nil)
	deletePath := receiptPath + "/items/" + draft.ReceiptItemID.String() + "?expected_version=" + strconv.FormatInt(newDraft.Version, 10)
	receivingOK[map[string]any](t, f.app, "DELETE", deletePath, f.token, nil)
	returned = lookup("ready")
	if returned.Total != 1 || returned.Items[0].PhotoCount != 1 || returned.Items[0].ReviewItemID != nil {
		t.Fatalf("deleting the review item failed to restore the registration: %+v", returned)
	}
	batch = receivingOK[quickBatchResponse](t, f.app, "POST", path+"/submit-batch", f.token, selectQuick(valid))
	if batch.Receipt == nil || batch.Receipt.AcceptedDeviceCount != 1 || len(batch.Issues) != 0 {
		t.Fatalf("exception blocked the valid device: %+v", batch)
	}
	// Evidence and rejection can still be recorded for a staged device once the plan is full.
	exception = f.photoQuick(t, path, returned.Items[0])
	draft = transfer(exception, uuid.NewString())
	receiptPath = "/receipts/" + draft.ReceiptID.String()
	itemPath = receiptPath + "/items/" + draft.ReceiptItemID.String()
	detail := receivingOK[domain.Receipt](t, f.app, "GET", receiptPath, f.token, nil)
	updated := receivingOK[struct {
		Version int64 `json:"receipt_version"`
	}](t, f.app, "PUT", itemPath, f.token, map[string]any{
		"expected_version": detail.Version,
		"data": map[string]any{
			"serial_number": exception.SerialNumber, "inspection_result": "reject", "inspected_at": time.Now().UTC(), "reject_reason": "外观破损",
			"location": map[string]any{"warehouse_id": f.warehouse.ID},
		},
	})
	result := receivingOK[domain.ReceiptResult](t, f.app, "POST", receiptPath+"/complete", f.token, map[string]any{"expected_version": updated.Version})
	if result.AcceptedDeviceCount != 0 || result.RejectedDeviceCount != 1 || lookup("review").Total != 0 {
		t.Fatalf("rejected item became inventory or remained under review: %+v", result)
	}
	if archived := receivingOK[response.PageData[domain.AssetAttachment]](t, f.app, "GET", itemPath+"/photos", f.token, nil); archived.Total != 2 {
		t.Fatalf("reject receipt must preserve both photos: %+v", archived)
	}
}

func TestQuickTransferCanPassOrdinaryInspection(t *testing.T) {
	f := newReceivingFixture(t, 1)
	path := "/receiving-jobs/" + f.order.ID.String()
	item := f.photoQuick(t, path, f.scanQuick(t, path, "QUICK-RECHECK"))
	draft := receivingOK[quickTransferResponse](t, f.app, "POST", path+"/items/"+item.ID.String()+"/transfer", f.token, map[string]any{
		"expected_version": item.Version, "reason": "需核对配置",
	})
	receiptPath := "/receipts/" + draft.ReceiptID.String()
	receipt := receivingOK[domain.Receipt](t, f.app, "GET", receiptPath, f.token, nil)
	correctedSN := "QUICK-RECHECK-001"
	updated := receivingOK[struct {
		Version int64 `json:"receipt_version"`
	}](t, f.app, "PUT", receiptPath+"/items/"+draft.ReceiptItemID.String(), f.token, map[string]any{
		"expected_version": receipt.Version,
		"data": map[string]any{
			"serial_number": correctedSN, "inspection_result": "pass", "inspected_at": time.Now().UTC(), "configuration_confirmed": true,
			"location": map[string]any{"warehouse_id": f.warehouse.ID},
		},
	})
	result := receivingOK[domain.ReceiptResult](t, f.app, "POST", receiptPath+"/complete", f.token, map[string]any{"expected_version": updated.Version})
	accepted := receivingOK[response.PageData[domain.QuickItem]](t, f.app, "GET", path+"/items?state=accepted&serial_number="+correctedSN, f.token, nil)
	if result.AcceptedDeviceCount != 1 || accepted.Total != 1 || accepted.Items[0].ID != item.ID || accepted.Items[0].ReceiptID == nil || *accepted.Items[0].ReceiptID != draft.ReceiptID || accepted.Items[0].PhotoCount != 1 {
		t.Fatalf("ordinary acceptance missing from the station: receipt=%+v, items=%+v", result, accepted)
	}
	var staged, archived int64
	if err := f.container.DB.Table("ast_quick_photo").Where("item_id = ?", item.ID).Count(&staged).Error; err != nil || staged != 0 {
		t.Fatalf("staged photo count = %d, err=%v", staged, err)
	}
	if err := f.container.DB.Model(&domain.AssetAttachment{}).Where("receipt_item_id = ? AND baseline_id IS NOT NULL", draft.ReceiptItemID).Count(&archived).Error; err != nil || archived != 1 {
		t.Fatalf("archived photo count = %d, err=%v", archived, err)
	}
}
