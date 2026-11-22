package service

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"image"
	"strconv"
	"strings"

	"github.com/google/uuid"
	"infranexus/internal/domain"
)

type quickScan struct {
	LineID       uuid.UUID            `json:"line_id"`
	SerialNumber string               `json:"serial_number"`
	Location     domain.AssetLocation `json:"location"`
}
type quickScanResult struct {
	domain.QuickItem
	AlreadyRegistered bool `json:"already_registered,omitzero"`
}
type quickBatchScan struct {
	LineID        uuid.UUID            `json:"line_id"`
	Location      domain.AssetLocation `json:"location"`
	SerialNumbers []string             `json:"serial_numbers"`
}
type quickSelection struct {
	ID      uuid.UUID `json:"id"`
	Version int64     `json:"version"`
}
type quickSubmit struct {
	Items []quickSelection `json:"items"`
}

func (s *receivingService) quickReceive(ctx context.Context, r domain.ReceivingRepositories, c domain.ReceivingCall) (any, error) {
	if c.Operation == "quick.progress.get" {
		return r.QuickProgress.Get(ctx, c.ID)
	}
	order, err := r.ArrivalOrders.Get(ctx, c.ID, !assetReadOperation(c.Operation))
	if err != nil {
		return nil, err
	}
	if c.Operation == "quick.items.list" {
		q, err := assetFilterQuery(c, "line_id", "operator_id")
		if err != nil {
			return nil, err
		}
		q.Filters = append(q.Filters, domain.AssetFilter{Field: "order_id", Value: order.ID})
		if serial := c.Query["serial_number"]; serial != "" {
			_, normalized, err := assetSN(&serial)
			if err != nil {
				return nil, err
			}
			q.Filters = append(q.Filters, domain.AssetFilter{Field: "normalized_sn", Value: *normalized})
		}
		if raw := c.Query["item_ids"]; raw != "" {
			values := strings.Split(raw, ",")
			if len(values) > 50 {
				return nil, assetErr("LIMIT_EXCEEDED", "每次最多查询 50 台设备")
			}
			ids := make([]uuid.UUID, 0, len(values))
			for _, value := range values {
				id, err := uuid.Parse(value)
				if err != nil || id == uuid.Nil {
					return nil, assetErr("VALIDATION_FAILED", "设备列表包含无效 ID")
				}
				ids = append(ids, id)
			}
			q.Filters = append(q.Filters, domain.AssetFilter{Field: "quick_item_ids", Value: ids})
		}
		if state := c.Query["state"]; state != "" {
			q.Filters = append(q.Filters, domain.AssetFilter{Field: "quick_state", Value: state})
		}
		return r.QuickItems.List(ctx, q)
	}
	if c.Operation == "quick.discard" {
		item, err := r.QuickItems.Get(ctx, c.ItemID, true)
		if err != nil {
			return nil, err
		}
		if item.OrderID != order.ID || item.ReceiptID != nil {
			return nil, assetErr("STATE_CONFLICT", "仅可撤回本订单尚未入库的登记")
		}
		version, err := strconv.ParseInt(c.Query["expected_version"], 10, 64)
		if err != nil {
			return nil, assetErr("VALIDATION_FAILED", "缺少有效版本")
		}
		if err = assetVersion(item.Version, version); err != nil {
			return nil, err
		}
		return item, r.QuickItems.Delete(ctx, item.ID)
	}
	resolvesExisting := c.Operation == "quick.transfer" || c.Operation == "quick.photo" || c.Operation == "quick.submit.batch"
	if order.State != "open" && !(order.State == "completed" && resolvesExisting) {
		return nil, assetErr("ORDER_NOT_OPEN", "该订单未开放收货")
	}
	switch c.Operation {
	case "quick.scan":
		in, err := assetDecode[quickScan](c.Body)
		if err != nil {
			return nil, err
		}
		items, err := registerQuickItems(ctx, r, c, quickBatchScan{LineID: in.LineID, Location: in.Location, SerialNumbers: []string{in.SerialNumber}})
		if err != nil {
			return nil, err
		}
		return items[0], nil
	case "quick.scans.batch":
		in, err := assetDecode[quickBatchScan](c.Body)
		if err != nil {
			return nil, err
		}
		items, err := registerQuickItems(ctx, r, c, in)
		if err != nil {
			return nil, err
		}
		return len(items), nil
	case "quick.photo":
		item, err := r.QuickItems.Get(ctx, c.ItemID, true)
		if err != nil {
			return nil, err
		}
		if item.OrderID != order.ID || item.ReceiptID != nil {
			return nil, assetErr("STATE_CONFLICT", "设备不在当前待核验清单中")
		}
		if len(c.File) > 10*1024*1024 {
			return nil, assetErr("UPLOAD_TOO_LARGE", "文件超过 10 MiB")
		}
		if item.PhotoCount >= 20 {
			return nil, assetErr("LIMIT_EXCEEDED", "每台设备最多 20 张照片")
		}
		cfg, format, err := image.DecodeConfig(bytes.NewReader(c.File))
		if err != nil || (format != "jpeg" && format != "png") || int64(cfg.Width)*int64(cfg.Height) > 40000000 {
			return nil, assetErr("UNSUPPORTED_IMAGE_TYPE", "请选择有效且不超过 4000 万像素的 JPEG 或 PNG")
		}
		if _, _, err = image.Decode(bytes.NewReader(c.File)); err != nil {
			return nil, assetErr("UNSUPPORTED_IMAGE_TYPE", "图片损坏")
		}
		hash := sha256.Sum256(c.File)
		photo := domain.QuickPhoto{ItemID: item.ID, Filename: c.Filename, MIME: "image/" + format, SHA256: hex.EncodeToString(hash[:]), OperatorID: c.ActorID, Content: c.File}
		if err = r.QuickPhotos.Create(ctx, &photo); err != nil {
			return nil, err
		}
		item.PhotoCount++
		item.Version++
		return item, r.QuickItems.Save(ctx, item)
	case "quick.transfer":
		return transferQuickItem(ctx, r, c, order.ID)
	case "quick.submit", "quick.submit.batch":
		in, err := assetDecode[quickSubmit](c.Body)
		if err != nil {
			return nil, err
		}
		if len(in.Items) == 0 || len(in.Items) > 50 {
			return nil, assetErr("LIMIT_EXCEEDED", "每批确认 1 至 50 台")
		}
		return s.submitQuickBatch(ctx, r, c, order, in.Items)
	}
	return nil, assetErr("VALIDATION_FAILED", "未知收货操作")
}

func registerQuickItems(ctx context.Context, r domain.ReceivingRepositories, c domain.ReceivingCall, in quickBatchScan) ([]quickScanResult, error) {
	if len(in.SerialNumbers) == 0 || len(in.SerialNumbers) > 100 {
		return nil, assetErr("LIMIT_EXCEEDED", "每次登记 1 至 100 个序列号")
	}
	originals := make(map[string]string, len(in.SerialNumbers))
	normalized := make([]string, 0, len(in.SerialNumbers))
	for _, serial := range in.SerialNumbers {
		sn, norm, err := assetSN(&serial)
		if err != nil {
			return nil, err
		}
		if _, found := originals[*norm]; !found {
			normalized = append(normalized, *norm)
			originals[*norm] = *sn
		}
	}
	line, err := r.ArrivalLines.Get(ctx, in.LineID, false)
	if err != nil {
		return nil, err
	}
	if line.PurchaseBatchID != c.ID {
		return nil, assetErr("VALIDATION_FAILED", "型号明细不属于当前订单")
	}
	model, _, err := catalogPublished(ctx, r, line.DeviceModelRevisionID, false)
	if err != nil {
		return nil, err
	}
	location, err := assetLocation(ctx, r, &in.Location)
	if err != nil {
		return nil, err
	}
	q := assetQ("manufacturer_id", model.ManufacturerID)
	q.Filters = append(q.Filters, domain.AssetFilter{Field: "normalized_sn", Value: normalized})
	devices, err := r.AssetDevices.List(ctx, q)
	if err != nil {
		return nil, err
	}
	if len(devices.Items) > 0 {
		return nil, assetErr("SERIAL_CONFLICT", "设备已入库："+devices.Items[0].SerialNumber)
	}
	existing, err := r.QuickItems.List(ctx, q)
	if err != nil {
		return nil, err
	}
	found := make(map[string]domain.QuickItem, len(existing.Items))
	for _, item := range existing.Items {
		if item.ReceiptID != nil || item.OrderID != c.ID || item.LineID != line.ID {
			return nil, assetErr("SERIAL_CONFLICT", "序列号已被其他收货记录使用："+item.SerialNumber)
		}
		if item.LocationID != *location {
			return nil, assetErr("SERIAL_CONFLICT", "序列号已登记在其他库位，请核对后从原记录补拍："+item.SerialNumber)
		}
		found[item.NormalizedSN] = item
	}
	result := make([]quickScanResult, 0, len(normalized))
	for _, norm := range normalized {
		item, ok := found[norm]
		if !ok {
			item = domain.QuickItem{OrderID: c.ID, LineID: line.ID, ManufacturerID: model.ManufacturerID, SerialNumber: originals[norm], NormalizedSN: norm, LocationID: *location, OperatorID: c.ActorID}
			if err = r.QuickItems.Create(ctx, &item); err != nil {
				return nil, err
			}
		}
		result = append(result, quickScanResult{QuickItem: item, AlreadyRegistered: ok})
	}
	return result, nil
}
